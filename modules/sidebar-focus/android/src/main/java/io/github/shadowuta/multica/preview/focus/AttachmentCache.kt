package io.github.shadowuta.multica.preview.focus

import java.io.File
import java.io.IOException

internal class AttachmentDiskSpace(val canClearViewed: Boolean) : IOException()
internal class AttachmentCacheFull : IOException()

internal class AttachmentCache(
  cacheDir: File,
  filesDir: File,
  private val boot: Int?,
  private val legacyBoot: Int?,
  private val usableSpace: () -> Long = { cacheDir.usableSpace },
  private val now: () -> Long = System::currentTimeMillis,
  private val maxBytes: Long = MAX_BYTES,
  private val diskReserve: Long = 1024L * 1024,
) {
  class Owner {
    internal var closed = false
  }

  private class Reservation(val owner: Owner, val bytes: Long) {
    var writing = true
    var discarded = false
  }

  private val staging = File(cacheDir, "attachment-staging")
  private val viewer = File(filesDir, VIEWER_DIRECTORY)
  private val legacyViewer = File(cacheDir, VIEWER_DIRECTORY)
  private val pending = mutableMapOf<String, Reservation>()

  fun stage(owner: Owner, id: String, size: Long, write: (File) -> Boolean): Boolean {
    val directory = reserve(owner, id, size)
    var complete = false
    try {
      complete = write(directory)
    } finally {
      complete = finish(id, complete)
    }
    return complete
  }

  @Synchronized
  private fun reserve(owner: Owner, id: String, size: Long): File {
    check(!owner.closed && id !in pending)
    val orphaned = staging.listFiles().orEmpty().filter { it.name !in pending }
    orphaned.forEach { it.deleteRecursively() }
    val entries = viewerEntries().sortedBy { it.lastModified() }
    var bytes = pending.values.sumOf { it.bytes } + orphaned.sumOf(::bytesIn) + entries.sumOf(::bytesIn)
    var count = pending.size + orphaned.count { it.exists() } + entries.size
    // Count outstanding writes and measure actual free space again after unlinking.
    val diskNeeded = size + diskReserve + pending.entries.sumOf { (key, reservation) ->
      (reservation.bytes - bytesIn(File(staging, key))).coerceAtLeast(0L)
    }
    val timestamp = now()
    for (entry in entries) {
      val age = timestamp - entry.lastModified()
      if (age < MAX_AGE && bytes + size <= maxBytes &&
        count < MAX_ENTRIES && usableSpace() >= diskNeeded) break
      if (!fromEarlierBoot(entry)) continue
      val before = bytesIn(entry)
      entry.deleteRecursively()
      bytes -= before - bytesIn(entry)
      if (!entry.exists()) count--
    }
    if (usableSpace() < diskNeeded) throw AttachmentDiskSpace(hasViewedBytes())
    if (bytes + size > maxBytes || count >= MAX_ENTRIES) throw AttachmentCacheFull()
    val directory = File(staging, id)
    check(!directory.exists())
    if (!(viewer.isDirectory || viewer.mkdirs()) || !directory.mkdirs()) {
      if (usableSpace() < diskNeeded) throw AttachmentDiskSpace(hasViewedBytes())
      throw IOException("Could not create attachment staging directory")
    }
    pending[id] = Reservation(owner, size)
    return directory
  }

  private fun fromEarlierBoot(entry: File): Boolean {
    // A receiving task can forward its temporary grant to an app without a viewer activity.
    // The source cannot enumerate those grants. Temporary grants end at reboot.
    val recordedBoot = if ('_' in entry.name) entry.name.substringBefore('_').toIntOrNull() else legacyBoot
    return boot != null && recordedBoot != null && recordedBoot < boot
  }

  @Synchronized
  private fun finish(id: String, complete: Boolean): Boolean {
    val reservation = checkNotNull(pending[id])
    if (!complete || reservation.discarded || reservation.owner.closed) {
      removeStage(id)
      return false
    }
    reservation.writing = false
    return true
  }

  private fun removeStage(id: String) {
    File(staging, id).deleteRecursively()
    pending.remove(id)
  }

  @Synchronized
  fun discard(owner: Owner, id: String) {
    val reservation = pending[id] ?: return
    if (reservation.owner !== owner) return
    if (reservation.writing) reservation.discarded = true else removeStage(id)
  }

  @Synchronized
  fun close(owner: Owner) {
    owner.closed = true
    pending.keys.toList().forEach { discard(owner, it) }
  }

  @Synchronized
  fun stagedFile(owner: Owner, id: String): File {
    val reservation = checkNotNull(pending[id])
    check(reservation.owner === owner && !owner.closed && !reservation.writing && !reservation.discarded)
    return checkNotNull(File(staging, id).listFiles()?.singleOrNull()?.takeIf { it.isFile })
  }

  @Synchronized
  fun open(owner: Owner, id: String, launch: (File) -> Unit) {
    val reservation = checkNotNull(pending[id])
    check(reservation.owner === owner && !owner.closed && !reservation.writing)
    val source = File(staging, id)
    val name = requireNotNull(source.listFiles()?.singleOrNull()).name
    val stamp = boot?.toString() ?: "unknown"
    val destination = File(viewer, "${stamp}_$id")
    check(source.renameTo(destination))
    pending.remove(id)
    try {
      check(destination.setLastModified(now()))
      launch(File(destination, name))
    } catch (error: Exception) {
      destination.deleteRecursively()
      throw error
    }
  }

  @Synchronized
  fun clearViewer(revoke: (File) -> Unit) {
    for (entry in viewerEntries()) {
      entry.listFiles().orEmpty().filter(File::isFile).forEach(revoke)
      if (!entry.deleteRecursively()) throw IOException("Could not clear viewed attachments")
    }
  }

  private fun viewerEntries(): List<File> = viewer.listFiles().orEmpty().asList() + legacyViewer.listFiles().orEmpty().asList()

  @Synchronized
  fun hasViewedBytes(): Boolean = viewerEntries().any { bytesIn(it) > 0 }

  companion object {
    const val VIEWER_DIRECTORY = "issue-attachments"
    private const val MAX_BYTES = 256L * 1024 * 1024
    private const val MAX_ENTRIES = 16
    private const val MAX_AGE = 60 * 60 * 1000L

    // Runs at provider startup, before this process accepts new cache reservations.
    fun migrateLegacyViewer(cacheDir: File, filesDir: File, maxBytes: Long = MAX_BYTES) {
      val previous = File(cacheDir, VIEWER_DIRECTORY)
      val current = File(filesDir, VIEWER_DIRECTORY)
      val entries = previous.listFiles().orEmpty().filter(File::isDirectory)
      if (entries.isEmpty() || !(current.isDirectory || current.mkdirs())) return

      val retained = current.listFiles() ?: return
      var bytesLeft = maxBytes - retained.sumOf(::bytesIn)
      var entriesLeft = MAX_ENTRIES - retained.size
      for (entry in entries.sortedByDescending(File::lastModified)) {
        if (entriesLeft <= 0 || bytesLeft < 0) break
        val bytes = bytesIn(entry)
        val target = File(current, entry.name)
        if (bytes <= bytesLeft && !target.exists() && entry.renameTo(target)) {
          bytesLeft -= bytes
          entriesLeft--
        }
      }
    }

    private fun bytesIn(entry: File): Long =
      entry.walkTopDown().filter(File::isFile).sumOf(File::length)
  }
}
