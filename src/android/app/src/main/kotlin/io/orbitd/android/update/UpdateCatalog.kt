package io.orbitd.android.update

import java.net.URI
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Published Cloudflare R2 feed (`https://dl.orbitd.io/android/feed.json`). */
@Serializable
internal data class AndroidUpdateFeed(
    val schemaVersion: Int = 1,
    val updatedAt: String = "",
    val releases: List<UpdateManifest> = emptyList(),
)

/** One Android release entry in `dl.orbitd.io/android/feed.json`. */
@Serializable
data class UpdateManifest(
    val schemaVersion: Int,
    val tag: String,
    val applicationId: String,
    val versionName: String,
    val versionCode: Long,
    val minSdk: Int,
    val apkName: String,
    val apkUrl: String,
    val apkSize: Long,
    val sha256: String,
    val certSha256: String,
    val sourceSha: String = "",
    val publishedAt: String = "",
    val notes: String = "",
    val prerelease: Boolean = false,
)

@Serializable
data class AppRelease(val tag: String, val manifest: UpdateManifest, val prerelease: Boolean = false) {
    val isPrerelease: Boolean get() = prerelease || UpdateCatalog.isPrereleaseTag(tag)
}

/** What this installation is: the release a manifest must strictly improve on. */
internal data class Installed(val applicationId: String, val versionCode: Long, val sdk: Int, val signers: Set<String>)

internal object UpdateCatalog {
    const val TAG_PREFIX = "v"
    const val FEED_PATH = "/android/feed.json"
    const val MAX_APK_BYTES = 200L * 1024 * 1024
    const val CANDIDATE_LIMIT = 10
    private val sha256 = Regex("[0-9a-f]{64}")
    val json = Json { ignoreUnknownKeys = true }

    /** Whether a release tag or version name carries a SemVer prerelease suffix (e.g. `v0.2.2-beta.1`). */
    fun isPrereleaseTag(tag: String): Boolean = '-' in tag

    /** Whether a manifest entry is on the beta/prerelease channel. */
    fun isPrerelease(manifest: UpdateManifest): Boolean = manifest.prerelease || isPrereleaseTag(manifest.tag)

    /** Extracts `scheme://host[:port]` from a URL for strict same-origin APK checks. */
    fun originOf(url: String): String? = runCatching {
        val uri = URI(url)
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        val defaultPort = (scheme == "https" && uri.port == 443) || (scheme == "http" && uri.port == 80)
        if (uri.port > 0 && !defaultPort) "$scheme://$host:${uri.port}" else "$scheme://$host"
    }.getOrNull()

    /** Eligible v* releases from the R2 feed; pre-releases count only with [includeBeta]. */
    fun candidates(feed: AndroidUpdateFeed, includeBeta: Boolean = false): List<UpdateManifest> {
        if (feed.schemaVersion != 1) return emptyList()
        return feed.releases.asSequence()
            .filter { it.tag.startsWith(TAG_PREFIX) && (includeBeta || !isPrerelease(it)) }
            .take(CANDIDATE_LIMIT)
            .toList()
    }

    /** Null when [manifest] is an installable update for [installed] hosted on [allowedOrigin]; otherwise the first failed rule. */
    fun rejection(manifest: UpdateManifest, installed: Installed, allowedOrigin: String?): String? = when {
        manifest.schemaVersion != 1 -> "schema"
        manifest.tag != TAG_PREFIX + manifest.versionName -> "tag"
        manifest.applicationId != installed.applicationId -> "applicationId"
        installed.signers != setOf(digest(manifest.certSha256)) -> "certificate"
        manifest.minSdk > installed.sdk -> "minSdk"
        manifest.versionCode <= installed.versionCode -> "versionCode"
        !digest(manifest.sha256).matches(sha256) -> "sha256"
        manifest.apkSize !in 1..MAX_APK_BYTES -> "size"
        allowedOrigin == null || originOf(manifest.apkUrl) != allowedOrigin -> "origin"
        !manifest.apkUrl.endsWith("/" + manifest.apkName) -> "asset"
        else -> null
    }

    /** Normalizes apksigner/keytool fingerprints ("AB:CD…") to lowercase hex. */
    fun digest(value: String) = value.replace(":", "").lowercase()

    /** Honors HTTP 429 / Retry-After rate limiting headers. */
    fun rateLimitedUntil(code: Int, header: (String) -> String?, now: Long): Long? {
        if (code != 403 && code != 429) return null
        header("retry-after")?.trim()?.toLongOrNull()?.let { return now + it * 1000 }
        val exhausted = header("x-ratelimit-remaining")?.trim() == "0"
        if (exhausted) header("x-ratelimit-reset")?.trim()?.toLongOrNull()?.let { return maxOf(now, it * 1000) }
        return if (exhausted || code == 429) now + 60 * 60 * 1000 else null
    }
}
