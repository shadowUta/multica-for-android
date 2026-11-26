package io.github.shadowuta.multica.preview.focus

import android.content.ClipData
import android.content.Intent
import androidx.core.content.FileProvider
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID

class AttachmentFileProvider : FileProvider()

class AttachmentViewerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MulticaAttachmentViewer")

    Function("open") { name: String, rawMime: String, bytes: ByteArray ->
      val activity = requireNotNull(appContext.currentActivity)
      require(bytes.size <= 20 * 1024 * 1024)
      val root = File(activity.cacheDir, "issue-attachments")
      val cutoff = System.currentTimeMillis() - 60 * 60 * 1000
      root.listFiles()?.sortedByDescending { it.lastModified() }?.forEachIndexed { index, directory ->
        if (index >= 15 || directory.lastModified() < cutoff) directory.deleteRecursively()
      }
      val directory = File(root, UUID.randomUUID().toString())
      check(directory.mkdirs())
      val safeName = name.replace(Regex("[/\\\\\\p{Cntrl}]"), "_").trim().take(100)
        .takeUnless { it.isBlank() || it == "." || it == ".." } ?: "attachment"
      val mime = rawMime.substringBefore(';').trim().lowercase()
        .takeIf { it.matches(Regex("[a-z0-9.+-]+/[a-z0-9.+-]+")) && it != "application/vnd.android.package-archive" }
        ?: "application/octet-stream"
      try {
        val file = File(directory, safeName).apply { writeBytes(bytes) }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.attachment-files", file)
        activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, mime)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          clipData = ClipData.newRawUri(safeName, uri)
        })
      } catch (error: Exception) {
        directory.deleteRecursively()
        throw error
      }
    }
  }
}
