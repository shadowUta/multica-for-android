package io.github.shadowuta.multica.preview.focus

import android.content.ContentResolver
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.FileNotFoundException
import java.io.FilterOutputStream
import java.io.OutputStream

internal fun writeNewDocument(resolver: ContentResolver, destination: Uri, active: () -> Boolean, write: (OutputStream) -> Unit) {
  val knownSize = resolver.query(destination, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { row ->
    if (!row.moveToFirst() || row.isNull(0)) null else row.getLong(0)
  }
  check(knownSize == null || knownSize <= 0L) { "Choose a new document" }
  check(active())
  val file = try {
    requireNotNull(resolver.openFileDescriptor(destination, "rw"))
  } catch (error: FileNotFoundException) {
    // A newly created cloud document may only expose a write-only pipe.
    if (knownSize != 0L) throw error
    requireNotNull(resolver.openFileDescriptor(destination, "w"))
  }
  file.use { descriptor ->
    val size = descriptor.statSize
    check(size == 0L || (size < 0 && knownSize == 0L)) { "Choose an empty document" }
    val output = ParcelFileDescriptor.AutoCloseOutputStream(descriptor)
    // The archive writer closes its ZIP stream. Keep the underlying descriptor alive
    // through the final scope check so a cancelled export can restore an empty file.
    val stream = object : FilterOutputStream(output) {
      override fun write(bytes: ByteArray, offset: Int, count: Int) = out.write(bytes, offset, count)
      override fun close() = flush()
    }
    try {
      check(active())
      write(stream)
      stream.flush()
      check(active())
    } catch (error: Exception) {
      runCatching { output.channel.truncate(0) }
      runCatching { descriptor.closeWithError("Document export interrupted") }
      throw error
    } finally {
      output.close()
    }
  }
}
