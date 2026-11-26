package io.github.shadowuta.multica.preview.focus

import android.content.ClipData
import android.content.Intent
import androidx.core.content.FileProvider
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

class AttachmentFileProvider : FileProvider()

class AttachmentViewerModule : Module() {
  private class Transfer(val call: Call) {
    @Volatile var response: Response? = null
  }

  private val transfers = ConcurrentHashMap<String, Transfer>()
  private val client = OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .readTimeout(30, TimeUnit.SECONDS)
    .callTimeout(5, TimeUnit.MINUTES)
    .build()

  private fun cache(name: String) = File(requireNotNull(appContext.reactContext).cacheDir, name)
  private fun staging(id: String): File {
    require(UUID.fromString(id).toString() == id)
    return File(cache("attachment-staging"), id)
  }

  private fun close(id: String) {
    val transfer = transfers.remove(id) ?: return
    transfer.call.cancel()
    runCatching { transfer.response?.close() }
  }

  override fun definition() = ModuleDefinition {
    Name("MulticaAttachmentViewer")

    OnCreate { cache("attachment-staging").deleteRecursively() }
    OnDestroy { transfers.keys.forEach(::close) }

    Function("begin") { url: String, headers: Map<String, String> ->
      val target = url.toHttpUrl()
      require(target.isHttps && target.username.isEmpty() && target.password.isEmpty())
      val request = Request.Builder().url(target)
      headers.forEach { (name, value) -> request.header(name, value) }
      val id = UUID.randomUUID().toString()
      transfers[id] = Transfer(client.newCall(request.build()))
      id
    }

    AsyncFunction("response") { id: String ->
      val transfer = requireNotNull(transfers[id])
      val response = transfer.call.execute()
      transfer.response = response
      if (transfer.call.isCanceled()) {
        response.close()
        error("Download cancelled")
      }
      mapOf("status" to response.code, "location" to response.header("Location"))
    }

    AsyncFunction("save") { id: String, name: String, size: Int ->
      require(size in 0..(100 * 1024 * 1024))
      val transfer = requireNotNull(transfers[id])
      val response = requireNotNull(transfer.response)
      val directory = staging(id)
      val safeName = name.replace(Regex("[/\\\\\\p{Cntrl}]"), "_").trim().take(100)
        .takeUnless { it.isBlank() || it == "." || it == ".." } ?: "attachment"
      var complete = false
      try {
        response.use {
          val body = requireNotNull(it.body)
          val length = body.contentLength()
          if (length >= 0 && length != size.toLong()) return@use
          check(directory.mkdirs())
          val buffer = ByteArray(64 * 1024)
          var received = 0
          File(directory, safeName).outputStream().use { output ->
            val input = body.byteStream()
            while (!transfer.call.isCanceled()) {
              val count = input.read(buffer)
              if (count < 0) {
                complete = received == size
                break
              }
              if (count > size - received) break
              output.write(buffer, 0, count)
              received += count
            }
          }
        }
        complete
      } catch (error: Exception) {
        complete = false
        throw error
      } finally {
        if (!complete) directory.deleteRecursively()
      }
    }

    Function("close") { id: String -> close(id) }
    Function("discard") { id: String -> staging(id).deleteRecursively() }

    Function("open") { id: String, rawMime: String ->
      val activity = requireNotNull(appContext.currentActivity)
      val pending = staging(id)
      val name = requireNotNull(pending.listFiles()?.singleOrNull()).name
      val root = File(activity.cacheDir, "issue-attachments")
      val cutoff = System.currentTimeMillis() - 60 * 60 * 1000
      root.listFiles()?.sortedByDescending { it.lastModified() }?.forEachIndexed { index, directory ->
        if (index >= 15 || directory.lastModified() < cutoff) directory.deleteRecursively()
      }
      check(root.isDirectory || root.mkdirs())
      val directory = File(root, id)
      check(pending.renameTo(directory))
      val mime = rawMime.substringBefore(';').trim().lowercase()
        .takeIf { it.matches(Regex("[a-z0-9.+-]+/[a-z0-9.+-]+")) && it != "application/vnd.android.package-archive" }
        ?: "application/octet-stream"
      try {
        val file = File(directory, name)
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.attachment-files", file)
        activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, mime)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          clipData = ClipData.newRawUri(name, uri)
        })
      } catch (error: Exception) {
        directory.deleteRecursively()
        throw error
      }
    }
  }
}
