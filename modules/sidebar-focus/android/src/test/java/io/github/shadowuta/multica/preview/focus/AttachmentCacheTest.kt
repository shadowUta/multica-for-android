package io.github.shadowuta.multica.preview.focus

import java.io.File
import java.io.IOException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AttachmentCacheTest {
  @get:Rule val temporary = TemporaryFolder()

  private val filesDir get() = File(temporary.root, "files")
  private val viewer get() = File(filesDir, "issue-attachments")
  private val legacyViewer get() = File(temporary.root, "issue-attachments")
  private val staging get() = File(temporary.root, "attachment-staging")
  private var time = 10_000_000L
  private val owner = AttachmentCache.Owner()

  private fun cache(maxBytes: Long = 128, free: () -> Long = { 1_024L }) =
    AttachmentCache(temporary.root, filesDir, 2, 1, free, { time }, maxBytes, diskReserve = 4)

  private fun viewerFile(id: String, size: Int, age: Long): File {
    val directory = File(viewer, id).apply { check(mkdirs()) }
    val file = File(directory, "file.bin").apply { writeBytes(ByteArray(size) { 5 }) }
    check(directory.setLastModified(time - age))
    return file
  }

  private fun save(cache: AttachmentCache, id: String, size: Int) =
    cache.stage(owner, id, size.toLong()) { directory ->
      File(directory, "file.bin").writeBytes(ByteArray(size) { 7 })
      true
    }

  @Test fun evictsOldestEligibleFileBeforeWritingAndKeepsGrantedFilesReadable() {
    val active = viewerFile("2_active", 40, 180_000)
    val old = viewerFile("old", 40, 120_000)
    val recent = viewerFile("recent", 45, 90_000)
    val cache = cache()
    assertEquals(125L, active.length() + old.length() + recent.length())

    assertTrue(cache.stage(owner, "new", 30) { directory ->
      assertFalse(old.exists())
      assertEquals(85L, active.length() + recent.length())
      File(directory, "file.bin").writeBytes(ByteArray(30) { 7 })
      true
    })
    cache.open(owner, "new") { assertArrayEquals(ByteArray(30) { 7 }, it.readBytes()) }
    assertArrayEquals(ByteArray(40) { 5 }, active.readBytes())
    assertEquals(115L, viewer.walkTopDown().filter(File::isFile).sumOf(File::length))
  }

  @Test fun clearsInterruptedStagingAndExpiredUngrantableFilesWithRoomToSpare() {
    val orphan = File(staging, "orphan/file.bin").apply {
      check(parentFile!!.mkdirs())
      writeBytes(ByteArray(8))
    }
    val expired = viewerFile("expired", 10, 3_600_000)
    val active = viewerFile("2_active", 10, 3_700_000)
    val recent = viewerFile("recent", 10, 120_000)

    assertTrue(save(cache(), "empty", 0))
    assertFalse(orphan.exists())
    assertFalse(expired.exists())
    assertTrue(recent.exists())
    assertArrayEquals(ByteArray(10) { 5 }, active.readBytes())
  }

  @Test fun checksSpaceAgainAfterEvictionAndRejectsBeforeWritingIfStillLow() {
    val old = viewerFile("old", 40, 120_000)
    val active = viewerFile("2_active", 50, 180_000)
    var free = 8L
    val cache = cache { free + if (old.exists()) 0L else 40L }
    val error = assertThrows(AttachmentDiskSpace::class.java) {
      cache.stage(owner, "retry", 45) { error("must not write") }
    }
    assertTrue(error.canClearViewed)
    assertFalse(old.exists())
    assertFalse(File(staging, "retry").exists())
    assertArrayEquals(ByteArray(50) { 5 }, active.readBytes())

    free++
    assertTrue(save(cache, "retry", 45))
  }

  @Test fun accountsForOutstandingTransfersAndProtectsRecentHandoffs() {
    val cache = cache(maxBytes = 12)
    assertTrue(cache.stage(owner, "first", 8) { directory ->
      assertThrows(AttachmentCacheFull::class.java) { save(cache, "second", 5) }
      File(directory, "file.bin").writeBytes(ByteArray(8))
      true
    })
    lateinit var viewing: File
    cache.open(owner, "first") { viewing = it }
    assertThrows(AttachmentCacheFull::class.java) { save(cache, "second", 5) }

    time += 60_000
    assertThrows(AttachmentCacheFull::class.java) { save(cache, "second", 5) }
    assertArrayEquals(ByteArray(8), viewing.readBytes())
    cache.clearViewer { file -> assertEquals(viewing, file); assertTrue(file.exists()) }
    assertTrue(save(cache, "second", 5))
    assertFalse(viewing.exists())
  }

  @Test fun reservesDiskSpaceForBytesThatOtherTransfersHaveNotWrittenYet() {
    val partial = File(staging, "first/file.bin")
    val cache = cache(free = { 16L - partial.length() })
    assertFalse(cache.stage(owner, "first", 8) {
      partial.writeBytes(ByteArray(4))
      assertThrows(AttachmentDiskSpace::class.java) { save(cache, "second", 5) }
      false
    })
    assertTrue(save(cache, "second", 5))
  }

  @Test fun preservesTheEntryCountLimitForEmptyFiles() {
    repeat(16) { viewerFile("empty-$it", 0, 120_000L + it) }
    val cache = cache()
    assertTrue(save(cache, "new", 0))
    cache.open(owner, "new") { assertTrue(it.exists()) }
    assertEquals(16, viewer.listFiles()!!.size)
    assertFalse(File(viewer, "empty-15").exists())
  }

  @Test fun closingOwnersReleasesFinishedStagesAndWaitsForAnActiveWriter() {
    val cache = cache(maxBytes = 16)
    val first = AttachmentCache.Owner()
    val second = AttachmentCache.Owner()
    assertTrue(cache.stage(first, "first", 8) { dir ->
      File(dir, "file.bin").writeBytes(ByteArray(8))
      true
    })
    assertFalse(cache.stage(second, "second", 8) { dir ->
      val partial = File(dir, "partial")
      partial.writeBytes(ByteArray(4))
      cache.close(first)
      cache.close(second)
      assertFalse(File(staging, "first").exists())
      assertTrue(partial.exists())
      assertThrows(AttachmentCacheFull::class.java) { save(cache, "third", 12) }
      true
    })
    assertFalse(File(staging, "second").exists())
    assertTrue(save(cache, "third", 12))
    assertThrows(IllegalStateException::class.java) {
      cache.stage(first, "late", 0) { error("owner was closed") }
    }
  }

  @Test fun aRecreatedModuleCanUseQuotaFromSeveralCompletedStages() {
    val cache = cache(maxBytes = 16)
    repeat(2) { index ->
      val outgoing = AttachmentCache.Owner()
      assertTrue(cache.stage(outgoing, "stage-$index", 12) { dir ->
        File(dir, "ready").writeBytes(ByteArray(12))
        true
      })
      cache.close(outgoing)
    }
    assertTrue(save(cache, "third", 12))
  }

  @Test fun keepsHandedOffFilesThroughProcessRestartAndReclaimsThemAfterBootChanges() {
    val cache = cache(maxBytes = 12)
    assertTrue(save(cache, "old", 8))
    lateinit var viewed: File
    cache.open(owner, "old") { viewed = it }
    time += 3_600_000

    val sameBoot = AttachmentCache(temporary.root, filesDir, 2, 1, { 1_024L }, { time }, 12, 4)
    assertThrows(AttachmentCacheFull::class.java) { save(sameBoot, "next", 8) }
    assertTrue(viewed.exists())

    val nextBoot = AttachmentCache(temporary.root, filesDir, 3, 1, { 1_024L }, { time }, 12, 4)
    assertTrue(save(nextBoot, "next", 8))
    assertFalse(viewed.exists())
  }

  @Test fun usesOneBudgetForPrivateAndUnmigratedViewerFiles() {
    val cache = cache(maxBytes = 16)
    val legacy = File(legacyViewer, "2_old/file.bin").apply {
      check(parentFile!!.mkdirs())
      writeBytes(ByteArray(6))
    }
    assertTrue(save(cache, "first", 8))
    lateinit var viewed: File
    cache.open(owner, "first") { viewed = it }
    assertEquals(viewer, viewed.parentFile?.parentFile)
    assertThrows(AttachmentCacheFull::class.java) { save(cache, "next", 4) }

    val revoked = mutableSetOf<File>()
    cache.clearViewer { revoked.add(it) }
    assertEquals(setOf(viewed, legacy), revoked)
    assertTrue(save(cache, "next", 4))
  }

  @Test fun migrationKeepsOversizedLegacyEntriesReadableAndAvailableToConfirmedClear() {
    viewerFile("2_existing", 10, 100_000)
    val legacy = List(3) { index ->
      File(legacyViewer, "old-$index/file.bin").apply {
        check(parentFile!!.mkdirs())
        writeBytes(ByteArray(90) { index.toByte() })
        check(parentFile!!.setLastModified(time - index * 10_000))
      }
    }

    repeat(2) { AttachmentCache.migrateLegacyViewer(temporary.root, filesDir, maxBytes = 256) }

    assertEquals(setOf("2_existing", "old-0", "old-1"), viewer.list()!!.toSet())
    assertArrayEquals(ByteArray(90) { 2 }, legacy[2].readBytes())
    val cache = AttachmentCache(temporary.root, filesDir, 2, 2, { 1_024L }, { time }, 256, 4)
    assertThrows(AttachmentCacheFull::class.java) { save(cache, "retry", 8) }
    val revoked = mutableListOf<File>()
    cache.clearViewer { revoked.add(it) }
    assertEquals(4, revoked.size)
    assertTrue(legacy[2] in revoked)
    assertFalse(legacy[2].exists())
    assertTrue(save(cache, "retry", 8))
  }

  @Test fun migrationSharesTheEntryLimitWithPreviouslyRetainedFiles() {
    repeat(15) { viewerFile("2_retained-$it", 0, 100_000) }
    repeat(3) { index ->
      File(legacyViewer, "old-$index").apply {
        check(mkdirs())
        File(this, "empty").createNewFile()
        check(setLastModified(time - index * 10_000))
      }
    }

    AttachmentCache.migrateLegacyViewer(temporary.root, filesDir)

    assertEquals(16, viewer.list()!!.size)
    assertTrue(File(viewer, "old-0/empty").exists())
    assertEquals(setOf("old-1", "old-2"), legacyViewer.list()!!.toSet())
  }

  @Test fun lowSpaceOffersCleanupOnlyWhenViewedBytesExist() {
    var free = 8L
    val cache = cache(free = { free })
    assertFalse(assertThrows(AttachmentDiskSpace::class.java) { save(cache, "first", 8) }.canClearViewed)
    viewerFile("2_recent", 8, 600)
    assertTrue(assertThrows(AttachmentDiskSpace::class.java) { save(cache, "retry", 8) }.canClearViewed)
    cache.clearViewer { free += it.length() }
    assertTrue(save(cache, "retry", 8))
  }

  @Test fun releasesPartialWritesAndFailedHandoffsSoTheSameBudgetCanBeRetried() {
    val cache = cache(maxBytes = 8)
    assertFalse(cache.stage(owner, "cancelled", 8) { directory ->
      File(directory, "partial.bin").writeBytes(ByteArray(3))
      false
    })
    assertThrows(IOException::class.java) {
      cache.stage(owner, "failed", 8) { directory ->
        File(directory, "partial.bin").writeBytes(ByteArray(3))
        throw IOException("interrupted")
      }
    }
    assertEquals(0, staging.listFiles()!!.size)

    assertTrue(save(cache, "retry", 8))
    assertThrows(IllegalStateException::class.java) { cache.open(owner, "retry") { error("no viewer") } }
    assertEquals(0, viewer.listFiles()!!.size)
    assertTrue(save(cache, "retry", 8))
    cache.discard(owner, "retry")
    assertTrue(save(cache, "retry", 8))
  }
}
