package io.orbitd.android.text

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.ExifInterface
import android.net.Uri
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import io.orbitd.android.attachments.AttachmentActions
import io.orbitd.android.attachments.ImageViewer
import io.orbitd.android.attachments.ImageViewerPage
import io.orbitd.android.attachments.upright
import io.orbitd.android.cards.ExpiredAttachmentFace
import io.orbitd.android.core.auth.*
import io.orbitd.android.core.cards.EvidenceFiles
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.AttachmentFolder
import io.orbitd.android.core.net.attachmentFolder
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.*
import io.orbitd.android.reader.ImageSizes
import io.orbitd.android.teams.LocalAccountsStore
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.net.URI
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/** Decodes image bytes into a display bitmap bounded to 1440 × 2560 px, turned upright as its EXIF says: the way the
 * viewer draws it, and the way the server measures the size a transcript image reserves. */
internal fun decodeTranscriptBitmap(bytes: ByteArray): Bitmap {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    require(bounds.outWidth > 0 && bounds.outHeight > 0)
    var sample = 1
    while (bounds.outWidth / sample > 1_440 || bounds.outHeight / sample > 2_560) sample *= 2
    val orientation = try {
        ExifInterface(bytes.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    } catch (_: IOException) { ExifInterface.ORIENTATION_NORMAL } // E.g. GIF has no EXIF.
    return upright(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
        ?: error("Unreadable image"), orientation)
}

/**
 * Bounded, login-epoch-scoped in-memory cache of decoded transcript and attachment bitmaps, with in-flight fetch
 * coalescing (mirroring iOS `AttachmentImageStore`).
 *
 * Seeded from the local bytes when the composer finishes uploading an image so the sending, sent, queued, accepted,
 * and echoed transcript bubbles all render the bitmap synchronously on their first frame without flashing a spinner
 * or re-downloading `GET /attachments/:id`. Never calls `Bitmap.recycle()` on eviction so any on-screen composable
 * holding an evicted bitmap remains safe.
 */
class ReaderImageCache(maxKiB: Int = defaultMaxKiB()) {
    private val cache = object : LruCache<String, Bitmap>(maxKiB.coerceAtLeast(1)) {
        override fun sizeOf(key: String, value: Bitmap): Int = maxOf(1, value.allocationByteCount / 1024)
    }
    private val inFlight = ConcurrentHashMap<String, CompletableDeferred<Bitmap>>()
    private val scopeLock = Any()
    private var scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun get(key: String): Bitmap? = cache.get(key)

    fun put(key: String, bitmap: Bitmap) {
        cache.put(key, bitmap)
    }

    /** Pre-fills the cache from local bytes already in hand (e.g. a freshly uploaded attachment). */
    suspend fun seedAttachment(id: String, bytes: ByteArray, guestSessionId: String? = null) {
        seedAttachmentIfMissing(id, { bytes }, guestSessionId)
    }

    /** Pre-fills the cache from [loadBytes] only if [id] is not already cached. */
    suspend fun seedAttachmentIfMissing(id: String, loadBytes: suspend () -> ByteArray?, guestSessionId: String? = null) {
        val key = attachmentKey(id, guestSessionId) ?: return
        if (cache.get(key) != null) return
        val bytes = loadBytes() ?: return
        val decoded = withContext(Dispatchers.Default) {
            runCatching { decodeTranscriptBitmap(bytes) }.getOrNull()
        } ?: return
        cache.put(key, decoded)
    }

    /** Returns the cached bitmap or coalesces concurrent fetches for [key] on the cache's own scope so cancelling one
     * caller (e.g. a LazyColumn item transitioning keys mid-send) does not abort the download for its replacement. */
    suspend fun getOrLoad(key: String, load: suspend () -> ByteArray): Bitmap {
        cache.get(key)?.let { return it }
        val activeScope = synchronized(scopeLock) { scope }
        var created: CompletableDeferred<Bitmap>? = null
        val deferred = inFlight.computeIfAbsent(key) {
            CompletableDeferred<Bitmap>().also { created = it }
        }
        val own = created
        if (own != null) {
            activeScope.launch {
                try {
                    val bytes = load()
                    val bitmap = withContext(Dispatchers.Default) { decodeTranscriptBitmap(bytes) }
                    if (isActive) cache.put(key, bitmap)
                    own.complete(bitmap)
                } catch (t: Throwable) {
                    own.completeExceptionally(t)
                } finally {
                    inFlight.remove(key, own)
                }
            }
        }
        return deferred.await()
    }

    fun clear() {
        val old = synchronized(scopeLock) {
            scope.also { scope = CoroutineScope(SupervisorJob() + Dispatchers.IO) }
        }
        old.cancel()
        inFlight.clear()
        cache.evictAll()
    }

    companion object {
        internal fun defaultMaxKiB(): Int =
            ((Runtime.getRuntime().maxMemory() / 1024L) / 8L).coerceIn(16 * 1024L, 64 * 1024L).toInt()

        internal fun attachmentKey(rawId: String, guestSessionId: String? = null): String? {
            val id = ObjectId.canonical(rawId) ?: rawId.takeIf { it.isNotBlank() } ?: return null
            return if (guestSessionId != null) "guest:${ObjectId.canonical(guestSessionId) ?: guestSessionId}:attachment:$id"
            else "attachment:$id"
        }

        internal fun sourceKey(source: String, sessionId: String?, guestSessionId: String?): String {
            if (source.startsWith("orbit-attachment:")) {
                attachmentKey(source.substringAfter(':'), guestSessionId)?.let { return it }
            }
            val scope = guestSessionId?.let { "guest:${ObjectId.canonical(it) ?: it}" }
                ?: sessionId?.let { "session:${ObjectId.canonical(it) ?: it}" }
                ?: "global"
            return "$scope:$source"
        }
    }
}

/** Fetched resource bytes along with server `Content-Type` and `Content-Disposition` filename when available. */
data class FetchedResource(val bytes: ByteArray, val mime: String? = null, val fileName: String? = null)

/** Only API paths can receive credentials. External image requests use a separate, bare client. [guestSessionId] is set on a guest
 * page's: its files are read through the guest door, since the owner's `attachments/:id` answers a guest 404. */
class ReaderResources(val auth: AuthSession, val handle: SessionHandle, val sessionId: String? = null,
    val available: () -> Boolean = { true }, val metadata: (String) -> Pair<String, String>? = { null },
    val images: () -> List<String> = { emptyList() }, val guestSessionId: String? = null,
    val imageCache: ReaderImageCache = ReaderImageCache(),
    /** The upright pixel size the session's events state for a picture's source, when they state one (`ImageSizes`). */
    val imageSize: (String) -> IntSize? = { null }) {
    /** Reads of the folder route in flight or answered, by attachment id. A bundle's files never
     * change once it is made, so an answered read is kept for the page's life; a failed one is
     * forgotten, so the next link to it asks again (web's `readFolderOnce`). */
    private val folderReads = ConcurrentHashMap<String, Deferred<FolderAnswer?>>()
    private val folderScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private class FolderAnswer(val folder: AttachmentFolder?)
    /** Link-supplied display names / MIME types recorded by file rows, folder cards, and sent file cards. */
    private val rememberedFiles = ConcurrentHashMap<String, Pair<String, String?>>()

    fun rememberFileMetadata(source: String, name: String?, mime: String? = null) {
        val clean = name?.trim()?.takeIf { it.isNotEmpty() } ?: return
        rememberedFiles[source] = clean to mime?.takeIf { it.isNotBlank() }
    }

    internal fun fileMetadata(source: String): Pair<String, String?>? {
        metadata(source)?.let { return it.first to it.second }
        return rememberedFiles[source]
    }

    private fun isCurrent(): Boolean = (auth.state.value as? AuthState.SignedIn)?.handle === handle && available()

    /** Synchronous in-memory cache lookup for [source]; returns null if uncached or if this session is no longer active. */
    fun cachedBitmap(source: String): Bitmap? {
        if (!isCurrent()) return null
        return imageCache.get(ReaderImageCache.sourceKey(source, sessionId, guestSessionId))
    }

    /** Loads and caches the decoded display bitmap for [source], coalescing concurrent loads for the same image. */
    suspend fun loadBitmap(source: String): Bitmap {
        if (!isCurrent()) throw SessionChanged()
        val key = ReaderImageCache.sourceKey(source, sessionId, guestSessionId)
        return imageCache.getOrLoad(key) { bytes(source) }
    }

    /** The folder bundle a link to [source] (`orbit-attachment:<id>`) opens, or null when it is one
     * file or the read failed — the link keeps its chip either way. Never asked on a guest page:
     * the route is the owner's alone, and a guest's links stay chips, as on web. */
    suspend fun folder(source: String): AttachmentFolder? {
        if (guestSessionId != null || !available()) return null
        val id = ObjectId.canonical(source.substringAfter(':')) ?: return null
        if ((auth.state.value as? AuthState.SignedIn)?.handle !== handle) throw SessionChanged()
        val read = folderReads.computeIfAbsent(id) {
            folderScope.async {
                try { FolderAnswer(auth.attachmentFolder(handle, id)) }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { null }
            }
        }.await() ?: run { folderReads.remove(id); return null }
        return read.folder
    }

    suspend fun bytes(source: String): ByteArray = fetchResource(source).bytes

    suspend fun fetchResource(source: String): FetchedResource {
        if ((auth.state.value as? AuthState.SignedIn)?.handle !== handle || !available()) throw SessionChanged()
        val request = resourceRequest(source, sessionId, guestSessionId)
        val result = if (request != null) {
            val response = auth.request(handle, request)
            val mime = response.header("content-type")?.substringBefore(';')?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
            val fileName = io.orbitd.android.core.net.AttachmentHeaders.contentDispositionFileName(response.header("content-disposition"))
            if (fileName != null || mime != null) {
                val existing = rememberedFiles[source]
                val resolvedName = io.orbitd.android.core.net.AttachmentHeaders.resolveAttachmentName(existing?.first ?: fileName.orEmpty(), fileName)
                if (resolvedName.isNotEmpty()) rememberFileMetadata(source, resolvedName, mime ?: existing?.second)
            }
            FetchedResource(response.body, mime, fileName)
        } else withContext(Dispatchers.IO) {
            val data = if (source.startsWith("data:image/") && source.substringBefore(',').endsWith(";base64")) {
                require(source.length <= MAX_BYTES * 2)
                Base64.getDecoder().decode(source.substringAfter(','))
            } else {
                require(externalImage(source))
                external.newCall(Request.Builder().url(source).build()).execute().use { response ->
                    check(response.isSuccessful)
                    val body = response.body ?: error("No image")
                    require(body.contentLength() <= MAX_BYTES)
                    val input = body.source()
                    input.request((MAX_BYTES + 1).toLong())
                    input.readByteArray(minOf(input.buffer.size, (MAX_BYTES + 1).toLong()))
                }
            }
            FetchedResource(data)
        }
        require(result.bytes.size <= MAX_BYTES)
        if ((auth.state.value as? AuthState.SignedIn)?.handle !== handle || !available()) throw SessionChanged()
        return result
    }
    companion object {
        private const val MAX_BYTES = 25 * 1024 * 1024 // Server's MAX_UPLOAD_BYTES.
        private val external = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .callTimeout(20, TimeUnit.SECONDS).build()
    }
}

internal fun resourceRequest(source: String, sessionId: String?, guestSessionId: String? = null): ApiRequest? {
    if (source.startsWith("orbit-attachment:")) {
        val id = ObjectId.canonical(source.substringAfter(':')) ?: return null
        val path = if (guestSessionId != null) listOf("guest-sessions", guestSessionId, "attachments", id) else listOf("attachments", id)
        return ApiRequest(path, maxResponseBytes = 25L * 1024 * 1024)
    }
    val rawPath = if (source.startsWith("file://", ignoreCase = true)) {
        runCatching { URI(source).path }.getOrNull() ?: return null
    } else {
        source
    }
    val path = rawPath.replace(Regex(":\\d+(?::\\d+)?(?:-\\d+(?::\\d+)?)?$"), "")
    val match = Regex("^/(?:root|home/[^/]+|Users/[^/]+)/\\.orbit/(?:uploads|worktrees)/([^/]+)/(.+)$").matchEntire(path) ?: return null
    if (!ObjectId.same(match.groupValues[1], sessionId) || match.groupValues[2].split('/').any { it == ".." }) return null
    return ApiRequest(listOf("sessions", sessionId!!, "artifacts"), query = listOf("path" to path), maxResponseBytes = 25L * 1024 * 1024)
}

/** An image on the open web, which only the bare client fetches: the two schemes iOS's `MarkdownImageView.remoteURL` takes. */
internal fun externalImage(source: String): Boolean = runCatching {
    val uri = URI(source)
    // http as well as https, as on iOS: the account owner's decision of 2026-10-15 (card 34g6JcZwpKTUcwc5WvuVx).
    uri.scheme in setOf("https", "http") && uri.host != null && uri.userInfo == null
}.getOrDefault(false)

val LocalReaderResources = staticCompositionLocalOf<ReaderResources?> { null }

/** A read of a file told its bytes have gone (410), and when they expired, from a server that says. */
internal data class ExpiredRead(val at: String?)

/** A web page in the browser, named outright: a page of the server that the App Links filter claims (AndroidManifest.xml)
 * would otherwise come straight back here. */
fun openInBrowser(context: Context, url: String) = context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))
    .addCategory(Intent.CATEGORY_BROWSABLE)
    .apply { selector = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER) })

@Composable
fun rememberReaderLinkHandler(resources: ReaderResources, open: (OrbitRoute) -> Unit): (String) -> Unit {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    val latestOpen by rememberUpdatedState(open)
    var file by remember { mutableStateOf<String?>(null) }
    // The catalog key of what to say.
    var message by remember { mutableStateOf<String?>(null) }
    val accounts = LocalAccountsStore.current
    LaunchedEffect(resources.available()) { if (!resources.available()) file = null }
    val handler: (String) -> Unit = remember(resources, context, accounts) { { raw ->
        val server = resources.handle.account.server
        val invite = TeamAccounts.inviteToken(raw)
        val teamPage = TeamAccounts.page(raw)?.takeIf { OrbitLinks.onServer(raw, server) }
        val route = OrbitLinks.parse(raw, server) ?: OrbitLinks.page(raw, server)
        when {
            accounts != null && invite != null -> accounts.invite = invite
            accounts != null && teamPage != null -> accounts.openIn(teamPage.second) { it.isTeam && it.slug == teamPage.first }
            route != null -> latestOpen(route)
            // A Scheduled chat's Run now offer: the card under the answer is the press, the link itself does nothing.
            raw.startsWith("orbit-run-now:") -> Unit
            resourceRequest(raw, resources.sessionId) != null -> file = raw
            runCatching { URI(raw).scheme?.lowercase() in setOf("https", "http", "mailto") }.getOrDefault(false) -> {
                try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(raw))) }
                catch (_: Exception) { message = Sessions.readerLinkNoApp }
            }
            else -> message = Sessions.readerLinkUnavailable
        }
    } }
    file?.takeIf { resources.available() }?.let { source ->
        val info = resources.fileMetadata(source)
        val name = info?.first ?: source.substringAfterLast('/').substringAfter(':').ifBlank { "orbit-file" }
        val mime = info?.second ?: android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
        AttachmentActions(
            name = name,
            mime = mime,
            bytes = { resources.bytes(source) },
            fetch = { resources.fetchResource(source) },
            contentKey = source,
            open = handler,
        ) { file = null }
    }
    message?.let { AlertDialog(onDismissRequest = { message = null }, text = { Text(l10n.t(it)) }, confirmButton = {
        TextButton(onClick = { message = null }) { Text(l10n.t(Common.ok)) }
    }) }
    return handler
}

/** Inline transcript image, matching iOS (`MarkdownImageView` in prose: fitted up to 300 × 460 dp without upscaling,
 * rounded with a subtle border, no caption or "Open image" — a tap opens [ImageViewer]; [inBubble]: a sent image
 * fitted to 300 × 360 dp, iOS `ChatAttachmentImage`; [square]: a cropped square of [squareSizeDp], iOS `ChatAttachmentThumb`). */
@Composable
fun TranscriptImage(source: String, alt: String, inBubble: Boolean = false, square: Boolean = false, squareSizeDp: Int = 96) {
    val l10n = LocalOrbitL10n.current
    val resources = LocalReaderResources.current
    var retry by remember { mutableIntStateOf(0) }
    var zoom by remember { mutableStateOf(false) }
    var failed by remember(source, resources) { mutableStateOf(false) }
    // Told its bytes have gone, there is nothing to try again: what is left of it is the placeholder.
    var expired by remember(source, resources) { mutableStateOf<ExpiredRead?>(null) }
    // Read cached bitmap synchronously so transitioning across pending/sent/queued/accepted/echo rows never flashes a spinner.
    var loaded by remember(source, resources, retry) { mutableStateOf(resources?.cachedBitmap(source)) }
    LaunchedEffect(source, resources, retry) {
        if (loaded != null) { failed = false; return@LaunchedEffect }
        withContext(Dispatchers.Main.immediate) {
            failed = false
            try {
                loaded = resources?.loadBitmap(source) ?: error("Unavailable image")
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                if (EvidenceFiles.isExpiredRead(failure)) expired = ExpiredRead(EvidenceFiles.expiredAtOf(failure)) else failed = true
            }
        }
    }
    // Fixed placeholder bounds prevent a late decode from displacing the reader's anchor. A picture whose size the events
    // state holds the very box it will be drawn in, fitted from that size both while it loads and once it has; any other
    // sent image holds its cap's height, and a prose image iOS `MarkdownImageView.placeholder`'s 200 × 140 dp tile.
    val shape = androidx.compose.foundation.shape.RoundedCornerShape(if (inBubble) 10.dp else 8.dp)
    val bitmap = loaded
    val imageBitmap = remember(bitmap) { bitmap?.asImageBitmap() }
    val gone = expired
    val fit = if (square) null else (resources?.imageSize(source) ?: bitmap?.let { IntSize(it.width, it.height) })
        ?.let { ImageSizes.fit(it.width, it.height, inBubble) }
    val placeholderFill = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)
    val bounds = when {
        square -> Modifier.size(squareSizeDp.dp)
        bitmap != null && fit != null -> Modifier.widthIn(max = fit.width).heightIn(max = fit.height)
        gone != null || failed -> Modifier
        fit != null -> Modifier.widthIn(max = fit.width).heightIn(max = fit.height)
        inBubble -> Modifier.size(200.dp, 360.dp)
        else -> Modifier.size(200.dp, 140.dp).clip(shape).background(placeholderFill)
    }
    val borderAlpha = if (inBubble) 0.12f else 0.08f
    Box(bounds, contentAlignment = androidx.compose.ui.Alignment.Center) {
        when {
            bitmap != null && imageBitmap != null -> Image(
                imageBitmap,
                alt.ifBlank { l10n.t(Sessions.transcriptImage) },
                (fit?.let { Modifier.aspectRatio(it.width / it.height) } ?: Modifier.fillMaxSize())
                    .then(
                        if (inBubble) Modifier.shadow(
                            2.dp,
                            shape,
                            clip = false,
                            ambientColor = Color.Black.copy(alpha = 0.14f),
                            spotColor = Color.Black.copy(alpha = 0.14f),
                        ) else Modifier
                    )
                    .clip(shape)
                    .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = borderAlpha), shape)
                    .clickable { zoom = true }
                    .then(if (inBubble) Modifier.testTag("user-turn-image") else Modifier),
                contentScale = if (square) ContentScale.Crop else ContentScale.Fit,
            )
            gone != null -> ExpiredAttachmentFace(
                gone.at,
                (if (square) Modifier.size(squareSizeDp.dp) else Modifier.size(120.dp, 90.dp)).testTag("attachment-expired"),
            )
            failed -> TextButton(onClick = { retry++ }) { Text(l10n.t(Sessions.readerLinkImageRetry)) }
            // The same ratio in the same bounds as the loaded picture's, so the two measure alike.
            fit != null -> Box(
                Modifier.aspectRatio(fit.width / fit.height)
                    .then(if (inBubble) Modifier else Modifier.clip(shape).background(placeholderFill))
                    .testTag("transcript-image-placeholder"),
                contentAlignment = androidx.compose.ui.Alignment.Center,
            ) { CircularProgressIndicator() }
            else -> CircularProgressIndicator()
        }
    }
    val docImages = LocalMarkdownImages.current
    if (zoom && bitmap != null && resources?.available() == true) {
        val sessionGallery = resources.images()
        val sources = when {
            source in sessionGallery -> sessionGallery
            source in docImages -> docImages
            else -> listOf(source)
        }
        val startIndex = sources.indexOf(source).coerceAtLeast(0)
        ImageViewer(
            pages = sources.map { src ->
                val info = resources.metadata(src)
                ImageViewerPage(
                    key = src,
                    name = info?.first ?: (if (src == source) alt.ifBlank { "image.png" } else "image.png"),
                    mime = info?.second?.takeIf { it.startsWith("image/") } ?: "image/*",
                    bytes = { resources.bytes(src) },
                )
            },
            startIndex = startIndex,
            close = { zoom = false },
        )
    }
}
