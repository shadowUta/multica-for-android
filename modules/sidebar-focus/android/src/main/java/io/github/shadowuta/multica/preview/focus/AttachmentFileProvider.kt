package io.github.shadowuta.multica.preview.focus

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File

private const val LEGACY_ALIAS = "attachments"
private const val RETAINED_ALIAS = "retained-attachments"
private val entryName = Regex("[a-zA-Z0-9_-]+")

class AttachmentFileProvider : FileProvider() {
  override fun onCreate(): Boolean {
    val app = requireNotNull(context)
    val previous = File(app.cacheDir, "issue-attachments")
    val current = File(app.filesDir, "issue-attachments")
    val entries = previous.listFiles().orEmpty()
    if (entries.isNotEmpty() && (current.isDirectory || current.mkdirs())) {
      for (entry in entries) {
        val target = File(current, entry.name)
        if (!target.exists()) entry.renameTo(target)
      }
    }
    return super.onCreate()
  }

  // Android checks the caller's grant for the original URI before invoking these methods.
  private fun backingUri(uri: Uri): Uri {
    val segments = uri.pathSegments
    if (segments.size != 3 || segments[0] != LEGACY_ALIAS || !entryName.matches(segments[1])) return uri
    val entry = File(requireNotNull(context).filesDir, "issue-attachments/${segments[1]}")
    return if (entry.isDirectory) uri.withAlias(LEGACY_ALIAS, RETAINED_ALIAS) else uri
  }

  override fun openFile(uri: Uri, mode: String) = super.openFile(backingUri(uri), mode)

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
    selectionArgs: Array<out String>?, sortOrder: String?) =
    super.query(backingUri(uri), projection, selection, selectionArgs, sortOrder)

  override fun getType(uri: Uri) = super.getType(backingUri(uri))

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) =
    super.delete(backingUri(uri), selection, selectionArgs)
}

internal fun attachmentUri(context: Context, file: File) =
  FileProvider.getUriForFile(context, "${context.packageName}.attachment-files", file)

internal fun revokeAttachmentRead(context: Context, file: File) {
  val uri = attachmentUri(context, file)
  context.revokeUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
  if (uri.pathSegments.firstOrNull() == RETAINED_ALIAS) {
    context.revokeUriPermission(uri.withAlias(RETAINED_ALIAS, LEGACY_ALIAS), Intent.FLAG_GRANT_READ_URI_PERMISSION)
  }
}

private fun Uri.withAlias(from: String, to: String): Uri {
  val path = encodedPath ?: return this
  if (!path.startsWith("/$from/")) return this
  return buildUpon().encodedPath("/$to/" + path.removePrefix("/$from/")).build()
}
