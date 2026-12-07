package io.orbitd.android.core.drive

import org.junit.Assert.*
import org.junit.Test

/** The Android Drive's list, as the iPhone's (docs/mocks/drive-mac-android-files-native ⑤-⑦; OrbitKit DriveFilesNativeTests). */
class DriveFilesNativeTest {
    private val gib = 1024L * 1024 * 1024

    private fun entry(name: String, kind: String = "FILE", size: Long = 0, mtime: String = "2026-11-24T14:02:00Z") =
        DriveEntry(id = name, parentId = "root", kind = kind, name = name, sizeBytes = size, mtime = mtime)

    private fun sync(dest: String, status: String, total: Int? = null, done: Int = 0, bytesTotal: Long? = null, sent: Long = 0,
                     failed: Int = 0, handledAt: String? = null) =
        DriveSync(id = dest + status, status = status, destPath = dest, filesTotal = total, filesDone = done, bytesTotal = bytesTotal,
            bytesSent = sent, failedCount = failed, handledAt = handledAt)

    private fun upload(state: DriveUploadState, size: Long, sent: Long = 0) =
        DriveUploadItem(id = "u$size", name = "f$size", size = size, source = "f", sentBytes = sent, state = state)

    @Test fun theListEndsWithTheIphonesSummary() {
        val folders = listOf(entry("a", "FOLDER"), entry("b", "FOLDER"))
        assertEquals("2 folders", DriveLogic.folderSummary(folders))
        assertEquals("1 folder", DriveLogic.folderSummary(folders.take(1)))
        assertEquals("2 files", DriveLogic.folderSummary(listOf(entry("x"), entry("y"))))
        assertEquals("3 items", DriveLogic.folderSummary(folders + entry("x")))
        assertEquals("2 folders · 2 GiB used", DriveLogic.folderSummary(folders, DriveUsage(totalBytes = 2 * gib)))
    }

    @Test fun theStorageWarningUsesTheWebPillsWords() {
        assertNull(DriveLogic.storageAlert(null))
        assertNull(DriveLogic.storageAlert(DriveUsage(driveBytes = 89, quotaBytes = 100)))
        assertEquals(DriveLogic.StorageAlert("Drive 92% full", false), DriveLogic.storageAlert(DriveUsage(driveBytes = 92, quotaBytes = 100)))
        assertEquals(DriveLogic.StorageAlert("Drive full · uploads stopped", true), DriveLogic.storageAlert(DriveUsage(driveBytes = 100, quotaBytes = 100)))
        assertEquals(DriveLogic.StorageAlert("Drive storage 95% full", false),
            DriveLogic.storageAlert(DriveUsage(storeUsedBytes = 95, storeQuotaBytes = 100)))
        assertEquals(DriveLogic.StorageAlert("Drive full · uploads stopped", true),
            DriveLogic.storageAlert(DriveUsage(storeUsedBytes = 100, storeQuotaBytes = 100)))
        assertEquals(DriveLogic.StorageAlert("Drive storage 90% full", false), DriveLogic.storageAlert(DriveUsage(nearQuota = true)))
    }

    @Test fun sortKeepsFoldersFirstFlipsOnTheSameKeyAndIsKept() {
        val rows = listOf(entry("b.txt", size = 5, mtime = "2026-11-02T00:00:00Z"), entry("Zeta", "FOLDER"),
            entry("a.png", size = 9, mtime = "2026-11-01T00:00:00Z"), entry("c.md", size = 1, mtime = "2026-11-03T00:00:00Z"))
        val bySize = DriveLogic.Sort.BY_NAME.picking(DriveLogic.SortKey.SIZE)
        assertEquals(DriveLogic.Sort(DriveLogic.SortKey.SIZE, false), bySize)
        assertEquals(listOf("Zeta", "a.png", "b.txt", "c.md"), DriveLogic.sorted(rows, bySize).map { it.name })
        assertEquals(listOf("Zeta", "c.md", "b.txt", "a.png"), DriveLogic.sorted(rows, bySize.picking(DriveLogic.SortKey.SIZE)).map { it.name })
        assertEquals(listOf("Zeta", "c.md", "b.txt", "a.png"),
            DriveLogic.sorted(rows, DriveLogic.Sort(DriveLogic.SortKey.MODIFIED, false)).map { it.name })
        assertEquals(listOf("Zeta", "c.md", "a.png", "b.txt"), DriveLogic.sorted(rows, DriveLogic.Sort(DriveLogic.SortKey.TYPE, true)).map { it.name })
        assertEquals("modified.desc", DriveLogic.Sort(DriveLogic.SortKey.MODIFIED, false).raw)
        assertEquals(DriveLogic.Sort(DriveLogic.SortKey.MODIFIED, false), DriveLogic.Sort.of("modified.desc"))
        assertEquals(DriveLogic.Sort.BY_NAME, DriveLogic.Sort.of("nonsense"))
        assertEquals(DriveLogic.Sort.BY_NAME, DriveLogic.Sort.of(null))
        assertEquals("2 selected", DriveLogic.selectedCount(2))
        assertEquals("Move 3 items", DriveLogic.moveTitle(listOf("a", "b", "c")))
        assertEquals("Move “a”", DriveLogic.moveTitle(listOf("a")))
    }

    @Test fun aPathIsInAFolderOnlyAtABoundary() {
        assertTrue(DriveLogic.isIn("/Books/out", "/Books"))
        assertTrue(DriveLogic.isIn("/Books", "/Books/"))
        assertFalse(DriveLogic.isIn("/Bookshelf", "/Books"))
        assertTrue(DriveLogic.isIn("/anything", "/"))
    }

    @Test fun aFolderRowSaysWhatGoesOnInIt() {
        val running = sync("/Books/out", "UPLOADING", total = 42, done = 12, bytesTotal = 100, sent = 29)
        assertEquals(DriveLogic.FolderActivity.Running("Syncing · 12 of 42 files", 0.29), DriveLogic.folderActivity("/Books", listOf(running), emptyList()))
        assertNull(DriveLogic.folderActivity("/Bookshelf", listOf(running), emptyList()))
        assertEquals(DriveLogic.FolderActivity.Running("Syncing · checking files", null),
            DriveLogic.folderActivity("/Books", listOf(sync("/Books", "CHECKING")), emptyList()))
        val sending = listOf("/Books" to upload(DriveUploadState.UPLOADING, 10, 5), "/Books" to upload(DriveUploadState.QUEUED, 20))
        assertEquals("Uploading 2 files", (DriveLogic.folderActivity("/Books", emptyList(), sending) as DriveLogic.FolderActivity.Running).line)
        assertEquals("Syncing 1 folder · uploading 2 files",
            (DriveLogic.folderActivity("/Books", listOf(running), sending) as DriveLogic.FolderActivity.Running).line)
        assertNull("a finished upload says nothing", DriveLogic.folderActivity("/Books", emptyList(), listOf("/Books" to upload(DriveUploadState.DONE, 10, 10))))
        // A finished sync says nothing; one that left files behind stays until it is handled.
        assertNull(DriveLogic.folderActivity("/Lab", listOf(sync("/Lab", "DONE", done = 3)), emptyList()))
        assertEquals(DriveLogic.FolderActivity.Failed("1 file didn't sync"),
            DriveLogic.folderActivity("/Lab", listOf(sync("/Lab", "DONE", failed = 1)), emptyList()))
        assertEquals(DriveLogic.FolderActivity.Failed("Sync failed"), DriveLogic.folderActivity("/Lab", listOf(sync("/Lab", "FAILED")), emptyList()))
        assertNull(DriveLogic.folderActivity("/Lab", listOf(sync("/Lab", "DONE", failed = 1, handledAt = "2026-12-01T00:00:00Z")), emptyList()))
    }

    @Test fun aSyncsHandledAtIsRead() {
        val read = io.orbitd.android.core.protocol.Wire.decode(
            """{"syncs":[{"id":"s","status":"DONE","failedCount":2,"handledAt":"2026-12-01T00:00:00Z"}]}""".encodeToByteArray(),
            DriveSyncList.serializer())
        assertEquals("2026-12-01T00:00:00Z", read.syncs.single().handledAt)
        assertFalse(read.syncs.single().needsHandling)
    }
}
