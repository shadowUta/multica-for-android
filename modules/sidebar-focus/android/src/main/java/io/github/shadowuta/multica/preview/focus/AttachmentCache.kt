package io.github.shadowuta.multica.preview.focus

import java.io.File
import java.io.IOException

internal class AttachmentDiskSpace : IOException()
internal class AttachmentCacheFull : IOException()

internal class AttachmentCache(
  cacheDir: File,
  private val isInUse: (File, String?) -> Boolean,
  private val usableSpace: () -> Long = { cacheDir.usableSpace },
  private val now: () -> Long = System::currentTimeMillis,
  private val maxBytes: Long = 256L * 1024 * 1024,
  private val diskReserve: Long = 1024L * 1024,
) {
  private val staging = File(cacheDir, "attachment-staging")
  private val viewer = File(cacheDir, "issue-attachments")
  private val pending = mutableMapOf<String, Long>()

  fun stage(id: String, size: Long, write: (File) -> Boolean): Boolean {
    val directory = reserve(id, size)
    var complete = false
    try {
      complete = write(directory)
      return complete
    } finally {
      if (!complete) discard(id)
    }
  }

  @Synchronized
  private fun reserve(id: String, size: Long): File {
    check(id !in pending)
    val orphaned = staging.listFiles().orEmpty().filter { it.name !in pending }
    orphaned.forEach { it.deleteRecursively() }
    val entries = viewer.listFiles().orEmpty().sortedBy { it.lastModified() }
    var bytes = pending.values.sum() + orphaned.sumOf(::bytesIn) + entries.sumOf(::bytesIn)
    var count = pending.size + orphaned.count { it.exists() } + entries.size
    // Measure free space after unlinking. A deleted file with an open descriptor may still occupy disk.
    // Add outstanding reservations as a conservative bound on other writes to this volume.
    val diskNeeded = size + diskReserve + pending.entries.sumOf { (id, size) ->
      (size - bytesIn(File(staging, id))).coerceAtLeast(0L)
    }
    val timestamp = now()
    for (entry in entries) {
      val age = timestamp - entry.lastModified()
      if (age < MAX_AGE && bytes + size <= maxBytes &&
        count < MAX_ENTRIES && usableSpace() >= diskNeeded) break
      if (age < HANDOFF_GRACE || hasActiveGrant(entry)) continue
      val before = bytesIn(entry)
      entry.deleteRecursively()
      bytes -= before - bytesIn(entry)
      if (!entry.exists()) count--
    }
    if (usableSpace() < diskNeeded) throw AttachmentDiskSpace()
    if (bytes + size > maxBytes || count >= MAX_ENTRIES) throw AttachmentCacheFull()
    val directory = File(staging, id)
    check(!directory.exists())
    if (!(viewer.isDirectory || viewer.mkdirs()) || !directory.mkdirs()) {
      if (usableSpace() < diskNeeded) throw AttachmentDiskSpace()
      throw IOException("Could not create attachment staging directory")
    }
    pending[id] = size
    return directory
  }

  @Synchronized
  fun discard(id: String) {
    File(staging, id).deleteRecursively()
    pending.remove(id)
  }

  @Synchronized
  fun open(id: String, mime: String, launch: (File) -> Unit) {
    check(id in pending)
    val source = File(staging, id)
    val name = requireNotNull(source.listFiles()?.singleOrNull()).name
    val destination = File(viewer, id)
    check(destination.mkdir())
    try {
      // Store the launch type alongside the path so a later process still queries the right viewers.
      val content = File(destination, mime.replace('/', '!'))
      check(source.renameTo(content))
      pending.remove(id)
      check(destination.setLastModified(now()))
      launch(File(content, name))
    } catch (error: Exception) {
      destination.deleteRecursively()
      throw error
    }
  }

  private fun hasActiveGrant(entry: File): Boolean =
    entry.walkTopDown().filter(File::isFile).any { file ->
      val typeDirectory = file.parentFile?.takeUnless { it == entry }
      isInUse(file, typeDirectory?.name?.replace('!', '/'))
    }

  private fun bytesIn(entry: File): Long =
    entry.walkTopDown().filter(File::isFile).sumOf(File::length)

  private companion object {
    const val MAX_ENTRIES = 16
    const val MAX_AGE = 60 * 60 * 1000L
    const val HANDOFF_GRACE = 60 * 1000L
  }
}
