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

  private val viewer get() = File(temporary.root, "issue-attachments")
  private val staging get() = File(temporary.root, "attachment-staging")
  private var time = 10_000_000L
  private val granted = mutableSetOf<File>()

  private fun cache(maxBytes: Long = 128, free: () -> Long = { 1_024L }) =
    AttachmentCache(temporary.root, { file, _ -> file in granted }, free, { time }, maxBytes, diskReserve = 4)

  private fun viewerFile(id: String, size: Int, age: Long): File {
    val directory = File(viewer, id).apply { check(mkdirs()) }
    val file = File(directory, "file.bin").apply { writeBytes(ByteArray(size) { 5 }) }
    check(directory.setLastModified(time - age))
    return file
  }

  private fun save(cache: AttachmentCache, id: String, size: Int) =
    cache.stage(id, size.toLong()) { directory ->
      File(directory, "file.bin").writeBytes(ByteArray(size) { 7 })
      true
    }

  @Test fun evictsOldestEligibleFileBeforeWritingAndKeepsGrantedFilesReadable() {
    val active = viewerFile("active", 40, 180_000).also { granted.add(it) }
    val old = viewerFile("old", 40, 120_000)
    val recent = viewerFile("recent", 45, 90_000)
    val cache = cache()
    assertEquals(125L, active.length() + old.length() + recent.length())

    assertTrue(cache.stage("new", 30) { directory ->
      assertFalse(old.exists())
      assertEquals(85L, active.length() + recent.length())
      File(directory, "file.bin").writeBytes(ByteArray(30) { 7 })
      true
    })
    cache.open("new", "application/octet-stream") { assertArrayEquals(ByteArray(30) { 7 }, it.readBytes()) }
    assertArrayEquals(ByteArray(40) { 5 }, active.readBytes())
    assertEquals(115L, viewer.walkTopDown().filter(File::isFile).sumOf(File::length))
  }

  @Test fun clearsInterruptedStagingAndExpiredUngrantableFilesWithRoomToSpare() {
    val orphan = File(staging, "orphan/file.bin").apply {
      check(parentFile!!.mkdirs())
      writeBytes(ByteArray(8))
    }
    val expired = viewerFile("expired", 10, 3_600_000)
    val active = viewerFile("active", 10, 3_700_000).also { granted.add(it) }
    val recent = viewerFile("recent", 10, 120_000)

    assertTrue(save(cache(), "empty", 0))
    assertFalse(orphan.exists())
    assertFalse(expired.exists())
    assertTrue(recent.exists())
    assertArrayEquals(ByteArray(10) { 5 }, active.readBytes())
  }

  @Test fun checksSpaceAgainAfterEvictionAndRejectsBeforeWritingIfStillLow() {
    val old = viewerFile("old", 40, 120_000)
    val active = viewerFile("active", 50, 180_000).also { granted.add(it) }
    var free = 8L
    val cache = cache { free + if (old.exists()) 0L else 40L }
    assertThrows(AttachmentDiskSpace::class.java) {
      cache.stage("retry", 45) { error("must not write") }
    }
    assertFalse(old.exists())
    assertFalse(File(staging, "retry").exists())
    assertArrayEquals(ByteArray(50) { 5 }, active.readBytes())

    free++
    assertTrue(save(cache, "retry", 45))
  }

  @Test fun accountsForOutstandingTransfersAndProtectsRecentHandoffs() {
    val cache = cache(maxBytes = 12)
    assertTrue(cache.stage("first", 8) { directory ->
      assertThrows(AttachmentCacheFull::class.java) { save(cache, "second", 5) }
      File(directory, "file.bin").writeBytes(ByteArray(8))
      true
    })
    lateinit var viewing: File
    cache.open("first", "application/octet-stream") { viewing = it }
    assertThrows(AttachmentCacheFull::class.java) { save(cache, "second", 5) }
    granted.add(viewing)
    time += 60_000
    assertThrows(AttachmentCacheFull::class.java) { save(cache, "second", 5) }
    assertArrayEquals(ByteArray(8), viewing.readBytes())
    granted.remove(viewing)
    assertTrue(save(cache, "second", 5))
    assertFalse(viewing.exists())
  }

  @Test fun protectsGrantWithTheOriginalLaunchTypeAfterCacheRestart() {
    val original = cache(maxBytes = 12)
    assertTrue(save(original, "first", 8))
    lateinit var viewing: File
    original.open("first", "image/png") { viewing = it }
    assertEquals("file.bin", viewing.name)
    time += 60_000

    val restored = AttachmentCache(temporary.root, { file, mime ->
      file == viewing && mime == "image/png"
    }, { 1_024L }, { time }, maxBytes = 12, diskReserve = 4)

    assertThrows(AttachmentCacheFull::class.java) { save(restored, "second", 5) }
    assertArrayEquals(ByteArray(8) { 7 }, viewing.readBytes())
  }

  @Test fun reservesDiskSpaceForBytesThatOtherTransfersHaveNotWrittenYet() {
    val partial = File(staging, "first/file.bin")
    val cache = cache(free = { 16L - partial.length() })
    assertFalse(cache.stage("first", 8) {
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
    cache.open("new", "application/octet-stream") { assertTrue(it.exists()) }
    assertEquals(16, viewer.listFiles()!!.size)
    assertFalse(File(viewer, "empty-15").exists())
  }

  @Test fun releasesPartialWritesAndFailedHandoffsSoTheSameBudgetCanBeRetried() {
    val cache = cache(maxBytes = 8)
    assertFalse(cache.stage("cancelled", 8) { directory ->
      File(directory, "partial.bin").writeBytes(ByteArray(3))
      false
    })
    assertThrows(IOException::class.java) {
      cache.stage("failed", 8) { directory ->
        File(directory, "partial.bin").writeBytes(ByteArray(3))
        throw IOException("interrupted")
      }
    }
    assertEquals(0, staging.listFiles()!!.size)

    assertTrue(save(cache, "retry", 8))
    assertThrows(IllegalStateException::class.java) {
      cache.open("retry", "application/octet-stream") { error("no viewer") }
    }
    assertEquals(0, viewer.listFiles()!!.size)
    assertTrue(save(cache, "retry", 8))
    cache.discard("retry")
    assertTrue(save(cache, "retry", 8))
  }
}
