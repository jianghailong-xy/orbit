package io.orbitd.android.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UpdateCatalogTest {
    private val signer = "1535cc478f09a4209585518569428c9a0f12bd14add7309fba3547609ca82310"
    private val installed = Installed("io.orbitd.android", 5, 29, setOf(signer))
    private val origin = "https://dl.orbitd.io"

    private fun manifest(name: String = "0.2.0", code: Long = 6, tag: String = "v$name", prerelease: Boolean = '-' in tag) =
        UpdateManifest(
            schemaVersion = 1,
            tag = tag,
            applicationId = "io.orbitd.android",
            versionName = name,
            versionCode = code,
            minSdk = 29,
            apkName = "orbit-android-$name.apk",
            apkUrl = "$origin/android/$tag/orbit-android-$name.apk",
            apkSize = 1234,
            sha256 = "AB".repeat(32),
            certSha256 = signer.chunked(2).joinToString(":") { it.uppercase() },
            prerelease = prerelease,
        )

    @Test fun acceptsOnlyAStrictlyNewerReleaseOfThisPackageSignerAndOrigin() {
        val m = manifest()
        assertNull(UpdateCatalog.rejection(m, installed, origin))
        assertEquals("versionCode", UpdateCatalog.rejection(manifest(code = 5), installed, origin))
        assertEquals("applicationId", UpdateCatalog.rejection(m.copy(applicationId = "io.orbitd.android.debug"), installed, origin))
        assertEquals("certificate", UpdateCatalog.rejection(m.copy(certSha256 = "00".repeat(32)), installed, origin))
        assertEquals("certificate", UpdateCatalog.rejection(m, installed.copy(signers = setOf(signer, "11".repeat(32))), origin))
        assertEquals("minSdk", UpdateCatalog.rejection(m.copy(minSdk = 30), installed, origin))
        assertEquals("tag", UpdateCatalog.rejection(m.copy(tag = "v0.2.1"), installed, origin))
        assertEquals("tag", UpdateCatalog.rejection(m.copy(tag = "android-v0.2.0"), installed, origin))
        assertEquals("schema", UpdateCatalog.rejection(m.copy(schemaVersion = 2), installed, origin))
        assertEquals("sha256", UpdateCatalog.rejection(m.copy(sha256 = "xyz"), installed, origin))
        assertEquals("size", UpdateCatalog.rejection(m.copy(apkSize = 0), installed, origin))
        // Off-origin URLs (including GitHub or third-party hosts) are refused.
        assertEquals(
            "origin",
            UpdateCatalog.rejection(
                m.copy(apkUrl = "https://github.com/jianghailong-xy/orbit/releases/download/v0.2.0/orbit-android-0.2.0.apk"),
                installed,
                origin,
            ),
        )
        assertEquals("asset", UpdateCatalog.rejection(m.copy(apkUrl = "$origin/android/v0.2.0/other.apk"), installed, origin))
    }

    @Test fun candidatesRespectVTagPrefixAndBetaToggle() {
        val beta = manifest(name = "0.2.2-beta.1", code = 8)
        val stable = manifest(name = "0.2.1", code = 7)
        val legacy = manifest(name = "0.2.0", code = 6, tag = "android-v0.2.0")
        val feed = AndroidUpdateFeed(schemaVersion = 1, releases = listOf(beta, legacy, stable))

        assertEquals(listOf("v0.2.1"), UpdateCatalog.candidates(feed, includeBeta = false).map { it.tag })
        assertEquals(listOf("v0.2.2-beta.1", "v0.2.1"), UpdateCatalog.candidates(feed, includeBeta = true).map { it.tag })
        assertEquals(
            UpdateCatalog.CANDIDATE_LIMIT,
            UpdateCatalog.candidates(AndroidUpdateFeed(1, releases = List(20) { stable })).size,
        )
    }

    @Test fun rateLimitsHonorRetryAfterAndRateLimitHeaders() {
        val now = 1_000_000L
        fun headers(vararg pairs: Pair<String, String>): (String) -> String? = { name -> pairs.toMap()[name] }
        assertEquals(now + 30_000, UpdateCatalog.rateLimitedUntil(429, headers("retry-after" to "30"), now))
        assertEquals(
            5_000_000L,
            UpdateCatalog.rateLimitedUntil(403, headers("x-ratelimit-remaining" to "0", "x-ratelimit-reset" to "5000"), now),
        )
        assertEquals(now + 3_600_000, UpdateCatalog.rateLimitedUntil(403, headers("x-ratelimit-remaining" to "0"), now))
        assertNull("A 403 that is not a rate limit is an ordinary failure", UpdateCatalog.rateLimitedUntil(403, headers(), now))
        assertNull(UpdateCatalog.rateLimitedUntil(500, headers("retry-after" to "30"), now))
        assertEquals(signer, UpdateCatalog.digest(signer.chunked(2).joinToString(":") { it.uppercase() }))
    }
}
