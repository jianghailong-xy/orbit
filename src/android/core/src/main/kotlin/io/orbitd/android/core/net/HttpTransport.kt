package io.orbitd.android.core.net

import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink

enum class HttpMethod { GET, POST, PUT, PATCH, DELETE }

/** Which of the person's accounts a request is asked in (docs/team-design.md §3). */
sealed interface RequestAccount {
    /** The one the app is in. */
    data object Acting : RequestAccount
    /** This team, or with null none: the person's own account, and what is about the person rather than any account. */
    data class Named(val id: String?) : RequestAccount

    fun of(acting: String?): String? = when (this) { Acting -> acting; is Named -> id }

    companion object {
        /** Absent, a request is of the person's own account. */
        const val HEADER = "X-Orbit-Account"
        val Person = Named(null)
    }
}

/** Paths are segments relative to /api, never an arbitrary URL that could receive a bearer. */
class ApiRequest(
    path: List<String>,
    val method: HttpMethod = HttpMethod.GET,
    query: List<Pair<String, String>> = emptyList(),
    body: ByteArray? = null,
    val contentType: String = "application/json; charset=utf-8",
    val maxResponseBytes: Long? = null,
    val onUploadProgress: ((Long, Long) -> Unit)? = null,
    /** How long to wait for the answer once the request is sent, where OkHttp's 10 s default is too short (a DeepSeek call). */
    val readTimeoutSeconds: Long? = null,
    /** The whole call's limit where the 30 s default is too short: an 8 MiB Drive chunk on a slow connection. */
    val callTimeoutSeconds: Long? = null,
    /** More request headers, such as a Drive chunk's `X-Orbit-Chunk-Sha256` or a preview's `Range`. */
    headers: List<Pair<String, String>> = emptyList(),
    val account: RequestAccount = RequestAccount.Acting,
) {
    val headers = headers.toList()
    val path = path.toList()
    val query = query.toList()
    val body = body?.copyOf()
    override fun toString() = "ApiRequest($method, [redacted])"
}

class HttpRequest(
    val server: ServerAddress,
    val api: ApiRequest,
    val clientVersion: String,
    val accessToken: String? = null,
    /** The team it is asked in; null is the person's own account. */
    val accountId: String? = null,
) {
    override fun toString() = "HttpRequest([redacted])"
}

class ApiResponse(
    val status: Int,
    val body: ByteArray,
    /** Lower-cased response headers (e.g. `content-type`, `content-disposition`). */
    val headers: Map<String, String> = emptyMap(),
) {
    fun header(name: String): String? = headers[name.lowercase()]
    override fun toString() = "ApiResponse($status, [redacted])"
    fun requireSuccess(): ApiResponse {
        if (status !in 200..299) throw ApiError.parse(status, body)
        return this
    }
}

/** Shared Content-Disposition and attachment filename resolution matching web and OrbitKit. */
object AttachmentHeaders {
    private val genericNames = setOf("attached file", "file", "untitled file", "attachment", "download")
    private val starFilename = Regex("""filename\*\s*=\s*utf-8''([^;\s]+)""", RegexOption.IGNORE_CASE)
    private val plainFilename = Regex("""filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)""", RegexOption.IGNORE_CASE)
    private val extensionPattern = Regex("^[a-z0-9]{1,8}$", RegexOption.IGNORE_CASE)

    fun contentDispositionFileName(header: String?): String? {
        if (header.isNullOrEmpty()) return null
        starFilename.find(header)?.groupValues?.getOrNull(1)?.trim()?.takeIf { it.isNotEmpty() }?.let { encoded ->
            runCatching { java.net.URLDecoder.decode(encoded.replace("+", "%2B"), "UTF-8") }
                .getOrNull()?.takeIf { it.isNotEmpty() }?.let { return it }
        }
        plainFilename.find(header)?.let { match ->
            val raw = (match.groupValues[1].ifEmpty { match.groupValues[2] }).trim()
            if (raw.isNotEmpty()) return raw
        }
        return null
    }

    fun hasFileExtension(name: String?): Boolean {
        if (name.isNullOrEmpty()) return false
        val clean = name.substringBefore('?').substringBefore('#').substringAfterLast('/').substringAfterLast('\\')
        val dot = clean.lastIndexOf('.')
        return dot > 0 && extensionPattern.matches(clean.substring(dot + 1))
    }

    fun isGenericAttachmentName(name: String): Boolean = name.trim().lowercase() in genericNames

    fun resolveAttachmentName(label: String, headerFileName: String?): String {
        val cleanHeader = headerFileName?.trim()?.takeIf { it.isNotEmpty() } ?: return label
        if (isGenericAttachmentName(cleanHeader)) return label
        if (isGenericAttachmentName(label) || hasFileExtension(cleanHeader)) return cleanHeader
        return label
    }
}

fun interface HttpTransport {
    suspend fun execute(request: HttpRequest): ApiResponse
}

/** No disk HTTP cache, cookies, logging interceptor, redirects, or implicit credential replay. */
class OkHttpTransport(
    private val locale: () -> io.orbitd.android.core.i18n.UiLanguage = {
        io.orbitd.android.core.i18n.matchUiLanguage(listOf(java.util.Locale.getDefault().toLanguageTag()))
    },
) : HttpTransport {
    private val client = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        // A connect that fails has sent nothing, so the call may go on to the host's next address. Without this, after a
        // read timeout on 127.0.0.1 (which OkHttp then tries last), every later call to localhost failed on a refused ::1.
        .retryOnConnectionFailure(true)
        // Past connecting, the request may have reached the server: nothing the option retries from there is sent again.
        .addNetworkInterceptor { chain ->
            val response = try {
                chain.proceed(chain.request())
            } catch (e: IOException) {
                // OkHttp recovers from no InterruptedIOException other than a connect timeout.
                throw InterruptedIOException(e.message).apply { initCause(e) }
            }
            // OkHttp repeats a request answered 408 unless the answer asks it to wait.
            if (response.code == 408) response.newBuilder().header("Retry-After", "1").build() else response
        }
        .callTimeout(30, TimeUnit.SECONDS)
        .build()

    override suspend fun execute(request: HttpRequest): ApiResponse {
        val api = request.api
        val bytes = api.body ?: if (api.method in setOf(HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH)) ByteArray(0) else null
        val body = bytes?.let {
            object : RequestBody() {
                override fun contentType() = api.contentType.toMediaType()
                override fun contentLength() = it.size.toLong()
                override fun writeTo(sink: BufferedSink) {
                    var written = 0
                    api.onUploadProgress?.invoke(0, it.size.toLong())
                    while (written < it.size) {
                        val count = minOf(64 * 1024, it.size - written)
                        sink.write(it, written, count)
                        written += count
                        api.onUploadProgress?.invoke(written.toLong(), it.size.toLong())
                    }
                }
                // Also disables OkHttp's HTTP 503/408 follow-ups for rotating refresh requests.
                override fun isOneShot() = true
            }
        }
        val wire = Request.Builder()
            .url(request.server.endpoint(api.path, api.query))
            .header("X-Orbit-Client", "android/${request.clientVersion}")
            .header("Accept", "application/json")
            .header("X-Orbit-Locale", locale().tag)
            .apply { request.accessToken?.let { header("Authorization", "Bearer $it") } }
            .apply { request.accountId?.let { header(RequestAccount.HEADER, it) } }
            .apply { api.headers.forEach { (name, value) -> header(name, value) } }
            .method(api.method.name, body)
            .build()
        return suspendCancellableCoroutine { continuation ->
            val tuned = if (api.readTimeoutSeconds == null && api.callTimeoutSeconds == null) client else client.newBuilder().apply {
                api.readTimeoutSeconds?.let { readTimeout(it, TimeUnit.SECONDS) }
                api.callTimeoutSeconds?.let { callTimeout(it, TimeUnit.SECONDS) }
            }.build()
            val call = tuned.newCall(wire)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    continuation.resumeWithException(NetworkException())
                }
                override fun onResponse(call: Call, response: Response) {
                    io.orbitd.android.core.analytics.UsageAnalytics.apiCall(api.method.name, api.path, response.code)
                    response.use {
                        try {
                            val responseBody = it.body
                            val limit = api.maxResponseBytes
                            val data = if (responseBody == null) ByteArray(0) else if (limit == null) responseBody.bytes() else {
                                if (responseBody.contentLength() > limit) throw IOException("Response exceeds read limit")
                                val source = responseBody.source()
                                source.request(limit + 1)
                                if (source.buffer.size > limit) throw IOException("Response exceeds read limit")
                                source.readByteArray()
                            }
                            val responseHeaders = buildMap {
                                for (i in 0 until it.headers.size) {
                                    put(it.headers.name(i).lowercase(), it.headers.value(i))
                                }
                            }
                            continuation.resume(ApiResponse(it.code, data, responseHeaders))
                        } catch (_: IOException) {
                            continuation.resumeWithException(NetworkException())
                        }
                    }
                }
            })
        }
    }
}
