package io.orbitd.android.update

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.content.pm.PackageInstaller
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** A fake dl.orbitd.io R2 host: serves `/android/feed.json` and `/android/<tag>/<apk>`. */
internal class R2FeedFixture(val server: MockWebServer) {
    val releases = mutableListOf<UpdateManifest>()
    val files = ConcurrentHashMap<String, ByteArray>()
    val hits = ConcurrentHashMap<String, AtomicInteger>()
    val targets = java.util.concurrent.CopyOnWriteArrayList<String>()
    @Volatile var feedResponse: (() -> MockResponse)? = null
    val feedUrl get() = server.url(UpdateCatalog.FEED_PATH).toString()

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                hits.getOrPut(path) { AtomicInteger() }.incrementAndGet()
                targets += request.path!!
                if (path == UpdateCatalog.FEED_PATH) {
                    return feedResponse?.invoke()
                        ?: MockResponse().setBody(
                            Json.encodeToString(AndroidUpdateFeed(schemaVersion = 1, releases = releases.toList())),
                        )
                }
                return files[path]?.let { MockResponse().setBody(Buffer().write(it)) } ?: MockResponse().setResponseCode(404)
            }
        }
    }

    fun count(path: String) = hits[path]?.get() ?: 0

    fun publish(
        name: String,
        code: Long,
        apk: ByteArray,
        cert: String,
        applicationId: String = "io.orbitd.android",
        sha: String = sha256(apk),
        tag: String = "v$name",
        prerelease: Boolean = '-' in tag,
        notes: String = "Notes for $name",
        apkUrlOverride: String? = null,
    ): UpdateManifest {
        val apkName = "orbit-android-$name.apk"
        val apkUrl = apkUrlOverride ?: server.url("/android/$tag/$apkName").toString()
        val manifest = UpdateManifest(
            schemaVersion = 1,
            tag = tag,
            applicationId = applicationId,
            versionName = name,
            versionCode = code,
            minSdk = 29,
            apkName = apkName,
            apkUrl = apkUrl,
            apkSize = apk.size.toLong(),
            sha256 = sha,
            certSha256 = cert,
            sourceSha = "0".repeat(40),
            publishedAt = "2026-12-10T00:00:00Z",
            notes = notes,
            prerelease = prerelease,
        )
        files["/android/$tag/$apkName"] = apk
        releases.add(0, manifest)
        return manifest
    }

    companion object {
        fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    }
}

internal class FakeInspector(var signers: Set<String>) : PackageInspector {
    var archive: (File) -> ArchiveIdentity? = { null }
    var canInstall = true
    override fun installedSigners() = signers
    override fun archive(apk: File) = archive.invoke(apk)
    override fun canRequestInstalls() = canInstall
}

class Rotating : Activity() {
    override fun isChangingConfigurations() = true
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = Application::class)
class AppUpdaterTest {
    private val server = MockWebServer()
    private val r2 = R2FeedFixture(server)
    private val signer = "1535cc478f09a4209585518569428c9a0f12bd14add7309fba3547609ca82310"
    private val inspector = FakeInspector(setOf(signer))
    private val installed = mutableListOf<File>()
    private var now = 1_800_000_000_000L
    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val hour = 60 * 60 * 1000L

    @Before fun start() { server.start() }
    @After fun stop() { server.shutdown() }

    private fun updater(enabled: Boolean = true, defaultIncludeBeta: Boolean = false) = AppUpdater(
        app,
        CoroutineScope(Dispatchers.Unconfined),
        UpdateConfig(enabled, r2.feedUrl, "io.orbitd.android", 5, 29, "Orbit-Android/test", defaultIncludeBeta = defaultIncludeBeta),
        inspector,
        { installed += it },
        OkHttpClient(),
        { now },
        Dispatchers.Unconfined,
    )

    private fun foreground(updater: AppUpdater) {
        val activity = Robolectric.buildActivity(Activity::class.java).get()
        updater.onActivityStarted(activity)
        updater.onActivityStopped(activity)
    }

    private fun apk(seed: Int) = ByteArray(300_000) { (it * 31 + seed).toByte() }

    private fun acceptArchive(code: Long) {
        inspector.archive = { ArchiveIdentity("io.orbitd.android", code, setOf(signer)) }
    }

    @Test fun picksTheHighestCompatibleAndroidReleaseAndPromptsOnce() {
        r2.publish("0.8.5", 9, apk(12), signer, tag = "android-v0.8.5")
        r2.publish("0.8.0", 8, apk(2), signer, applicationId = "io.orbitd.android.upgradetest")
        r2.publish("0.7.5", 8, apk(13), signer, apkUrlOverride = "https://github.com/o/r/releases/download/v0.7.5/orbit-android-0.7.5.apk")
        r2.publish("0.7.0", 7, apk(3), "00".repeat(32))
        r2.publish("0.6.0", 6, apk(4), signer.uppercase())
        r2.publish("0.4.0", 4, apk(5), signer)
        val updater = updater()

        foreground(updater)

        val found = (updater.state.value as UpdateState.Available).release
        assertEquals(6L, found.manifest.versionCode)
        assertEquals("v0.6.0", found.tag)
        assertSame(found, updater.prompt.value)
        assertEquals(listOf(UpdateCatalog.FEED_PATH), r2.targets.toList())
        updater.dismissPrompt()
        assertNull(updater.prompt.value)

        now += 7 * hour
        foreground(updater)
        assertNull("A dismissed version is not prompted again", updater.prompt.value)
        r2.publish("0.6.1", 10, apk(6), signer)
        now += 7 * hour
        foreground(updater)
        assertEquals(10L, updater.prompt.value!!.manifest.versionCode)
    }

    @Test fun automaticChecksRunOnStartAndForegroundAtMostEverySixHours() {
        val updater = updater()
        foreground(updater)
        assertEquals(1, r2.count(UpdateCatalog.FEED_PATH))
        assertEquals(UpdateState.Current, updater.state.value)

        now += 5 * hour
        val activity = Robolectric.buildActivity(Activity::class.java).get()
        updater.onActivityStarted(activity)
        assertEquals("Within six hours nothing is requested", 1, r2.count(UpdateCatalog.FEED_PATH))
        updater.onActivityStopped(Robolectric.buildActivity(Rotating::class.java).get())
        now += hour
        updater.onActivityStarted(activity)
        assertEquals(1, r2.count(UpdateCatalog.FEED_PATH))

        updater.onActivityStopped(activity)
        foreground(updater)
        assertEquals(2, r2.count(UpdateCatalog.FEED_PATH))

        now -= 24 * hour
        foreground(updater)
        assertEquals(3, r2.count(UpdateCatalog.FEED_PATH))

        updater.checkNow()
        assertEquals("Manual checks are not throttled", 4, r2.count(UpdateCatalog.FEED_PATH))
    }

    @Test fun rateLimitsAndOutagesAreQuietForAutomaticChecks() {
        val reset = (now + 2 * hour) / 1000
        r2.feedResponse = { MockResponse().setResponseCode(429).addHeader("retry-after", "7200") }
        val updater = updater()

        foreground(updater)
        assertEquals(UpdateState.Idle, updater.state.value)
        assertNull(updater.prompt.value)

        updater.checkNow()
        val limited = updater.state.value as UpdateState.Failed
        assertEquals(UpdateFailure.RATE_LIMITED, limited.reason)
        assertEquals(reset * 1000, limited.retryAt)
        assertEquals("Waiting for the reset sends nothing", 1, r2.count(UpdateCatalog.FEED_PATH))

        now = reset * 1000 + 1
        r2.feedResponse = { MockResponse().setResponseCode(502) }
        updater.checkNow()
        assertEquals(UpdateFailure.CHECK_FAILED, (updater.state.value as UpdateState.Failed).reason)

        server.shutdown()
        now += 7 * hour
        foreground(updater)
        assertEquals(
            "An automatic check while offline changes nothing",
            UpdateFailure.CHECK_FAILED,
            (updater.state.value as UpdateState.Failed).reason,
        )
        updater.checkNow()
        assertEquals(UpdateFailure.OFFLINE, (updater.state.value as UpdateState.Failed).reason)
    }

    @Test fun debugBuildsNeverCheckForUpdates() {
        r2.publish("0.6.0", 6, apk(1), signer)
        val updater = updater(enabled = false)
        foreground(updater)
        updater.checkNow()
        assertEquals(UpdateState.Disabled, updater.state.value)
        assertEquals(0, server.requestCount)
    }

    @Test fun verifiedDownloadIsHandedToPackageInstaller() {
        val bytes = apk(7)
        r2.publish("0.6.0", 6, bytes, signer)
        acceptArchive(6)
        val updater = updater()
        updater.checkNow()
        val release = (updater.state.value as UpdateState.Available).release

        updater.install(release)

        assertEquals(UpdateState.Installing(release), updater.state.value)
        val file = installed.single()
        assertEquals(File(app.noBackupFilesDir, "updates/orbit-6.apk"), file)
        assertTrue(file.readBytes().contentEquals(bytes))
        assertFalse(File(file.path + ".part").exists())

        val confirm = Intent("android.content.pm.action.CONFIRM_INSTALL")
        updater.onInstallStatus(PackageInstaller.STATUS_PENDING_USER_ACTION, confirm)
        assertSame(confirm, updater.confirmation.value)
        updater.confirmationShown()
        updater.onInstallStatus(PackageInstaller.STATUS_FAILURE_ABORTED, null)
        assertEquals(UpdateState.Failed(UpdateFailure.INSTALL_CANCELLED, release), updater.state.value)

        updater.install(release)
        assertEquals(1, r2.count("/android/v0.6.0/orbit-android-0.6.0.apk"))
        assertEquals(2, installed.size)
    }

    @Test fun checksumMismatchDeletesTheDownload() {
        r2.publish("0.6.0", 6, apk(8), signer, sha = "ab".repeat(32))
        acceptArchive(6)
        val updater = updater()
        updater.checkNow()
        val release = (updater.state.value as UpdateState.Available).release
        updater.install(release)
        assertEquals(UpdateState.Failed(UpdateFailure.CHECKSUM, release), updater.state.value)
        assertTrue(installed.isEmpty())
        assertTrue(File(app.noBackupFilesDir, "updates").listFiles().orEmpty().isEmpty())
    }

    @Test fun anApkSignedWithAnotherCertificateIsRejected() {
        r2.publish("0.6.0", 6, apk(9), signer)
        inspector.archive = { ArchiveIdentity("io.orbitd.android", 6, setOf("00".repeat(32))) }
        val updater = updater()
        updater.checkNow()
        val release = (updater.state.value as UpdateState.Available).release
        updater.install(release)
        assertEquals(UpdateState.Failed(UpdateFailure.SIGNATURE, release), updater.state.value)
        assertTrue(installed.isEmpty())
        assertFalse(File(app.noBackupFilesDir, "updates/orbit-6.apk").exists())

        inspector.archive = { ArchiveIdentity("io.orbitd.android", 7, setOf(signer)) }
        updater.install(release)
        assertEquals(
            "The archive must be the version the manifest names",
            UpdateState.Failed(UpdateFailure.SIGNATURE, release),
            updater.state.value,
        )
    }

    @Test fun installPermissionIsRequestedAndTheUpdateResumesOnReturn() {
        r2.publish("0.6.0", 6, apk(10), signer)
        acceptArchive(6)
        inspector.canInstall = false
        val updater = updater()
        foreground(updater)
        val release = updater.prompt.value!!

        updater.install(release)
        assertEquals(UpdateState.PermissionRequired(release), updater.state.value)
        assertTrue(installed.isEmpty())

        foreground(updater)
        assertEquals(UpdateState.PermissionRequired(release), updater.state.value)
        inspector.canInstall = true
        foreground(updater)
        assertEquals(UpdateState.Installing(release), updater.state.value)
        assertEquals(1, installed.size)
    }

    @Test fun aStartedUpdateIsOfferedAgainAfterProcessDeath() {
        r2.publish("0.6.0", 6, apk(11), signer)
        acceptArchive(6)
        inspector.canInstall = false
        val first = updater()
        first.checkNow()
        val release = (first.state.value as UpdateState.Available).release
        first.install(release)
        assertEquals(UpdateState.PermissionRequired(release), first.state.value)

        inspector.canInstall = true
        val second = updater().also { it.start() }
        assertEquals(UpdateState.Available(release), second.state.value)
        assertEquals(release, second.prompt.value)
        second.install(release)
        assertEquals(UpdateState.Installing(release), second.state.value)
        assertEquals("The verified file is reused", 1, r2.count("/android/v0.6.0/orbit-android-0.6.0.apk"))
        assertEquals(1, installed.size)

        updater().also { it.start() }.dismissPrompt()
        assertNull(updater().also { it.start() }.prompt.value)
    }

    @Test fun downloadsOfOlderVersionsAreRemovedOnStart() {
        val dir = File(app.noBackupFilesDir, "updates").apply { mkdirs() }
        listOf("orbit-4.apk", "orbit-5.apk", "orbit-6.apk", "orbit-6.apk.part", "other").forEach { File(dir, it).writeText("x") }
        updater().start()
        assertEquals(listOf("orbit-6.apk"), dir.list()!!.sorted())
    }

    @Test fun betaUpdatesAreOfferedOnlyWhenOptedInAndChoicePersists() {
        r2.publish("0.7.0-beta.1", 7, apk(20), signer)
        val stable = updater(defaultIncludeBeta = false)
        assertFalse(stable.includeBeta.value)

        stable.checkNow()
        assertEquals(UpdateState.Current, stable.state.value)

        stable.setIncludeBeta(true)
        assertTrue(stable.includeBeta.value)
        assertEquals("Enabling beta clears stale up-to-date status", UpdateState.Idle, stable.state.value)
        stable.checkNow()
        val beta = (stable.state.value as UpdateState.Available).release
        assertEquals("v0.7.0-beta.1", beta.tag)
        assertTrue(beta.isPrerelease)

        assertTrue(updater(defaultIncludeBeta = false).includeBeta.value)

        stable.setIncludeBeta(false)
        assertFalse(stable.includeBeta.value)
        assertEquals(UpdateState.Idle, stable.state.value)
        assertNull(stable.prompt.value)
        stable.checkNow()
        assertEquals(UpdateState.Current, stable.state.value)

        r2.publish("0.6.0", 6, apk(21), signer)
        stable.checkNow()
        assertEquals("v0.6.0", (stable.state.value as UpdateState.Available).release.tag)
    }

    @Test fun installedBetaBuildDefaultsToBetaChannelUntilTurnedOff() {
        r2.publish("0.7.0-beta.2", 8, apk(22), signer)
        val betaInstall = updater(defaultIncludeBeta = true)
        assertTrue(betaInstall.includeBeta.value)

        betaInstall.checkNow()
        assertEquals("v0.7.0-beta.2", (betaInstall.state.value as UpdateState.Available).release.tag)

        betaInstall.setIncludeBeta(false)
        assertFalse("Explicit opt-out sticks even on a beta build", updater(defaultIncludeBeta = true).includeBeta.value)
    }
}
