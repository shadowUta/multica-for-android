package io.github.shadowuta.multica.preview.focus

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Process
import android.system.ErrnoException
import android.system.OsConstants
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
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

  private val cache by lazy {
    viewerCache(requireNotNull(appContext.reactContext).applicationContext)
  }

  private fun close(id: String) {
    val transfer = transfers.remove(id) ?: return
    transfer.call.cancel()
    runCatching { transfer.response?.close() }
  }

  override fun definition() = ModuleDefinition {
    Name("MulticaAttachmentViewer")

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
      val safeName = name.replace(Regex("[/\\\\\\p{Cntrl}]"), "_").trim().take(100)
        .takeUnless { it.isBlank() || it == "." || it == ".." } ?: "attachment"
      try {
        response.use { reply ->
          val body = requireNotNull(reply.body)
          val length = body.contentLength()
          if (transfer.call.isCanceled() || (length >= 0 && length != size.toLong())) return@use false
          cache.stage(id, size.toLong()) { directory ->
            File(directory, safeName).outputStream().use fileWrite@{ output ->
              val input = body.byteStream()
              val buffer = ByteArray(64 * 1024)
              var received = 0
              while (!transfer.call.isCanceled()) {
                val count = input.read(buffer)
                if (count < 0 || count > size - received) {
                  return@fileWrite count < 0 && received == size && !transfer.call.isCanceled()
                }
                output.write(buffer, 0, count)
                received += count
              }
              false
            }
          }
        }
      } catch (error: AttachmentCacheFull) {
        throw CodedException("ERR_ATTACHMENT_CACHE_FULL", "Attachments in use fill the cache", error)
      } catch (error: IOException) {
        if (error is AttachmentDiskSpace || generateSequence<Throwable>(error) { it.cause }.any {
          it is ErrnoException && (it.errno == OsConstants.ENOSPC || it.errno == OsConstants.EDQUOT)
        }) {
          throw CodedException("ERR_ATTACHMENT_DISK_SPACE", "Insufficient space for attachment", error)
        }
        throw error
      }
    }

    Function("close") { id: String -> close(id) }
    Function("discard") { id: String ->
      require(UUID.fromString(id).toString() == id)
      cache.discard(id)
    }

    Function("open") { id: String, rawMime: String ->
      val activity = requireNotNull(appContext.currentActivity)
      val mime = rawMime.substringBefore(';').trim().lowercase()
        .takeIf { it.matches(Regex("[a-z0-9.+-]{1,127}/[a-z0-9.+-]{1,127}")) && it != "application/vnd.android.package-archive" }
        ?: "application/octet-stream"
      cache.open(id, mime) { file ->
        val uri = attachmentUri(activity, file)
        activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, mime)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          clipData = ClipData.newRawUri(file.name, uri)
        })
      }
    }
  }

  private companion object {
    private var sharedCache: AttachmentCache? = null

    @Synchronized
    fun viewerCache(context: Context): AttachmentCache =
      sharedCache ?: AttachmentCache(context.cacheDir, isInUse = { file, mime ->
        val uri = attachmentUri(context, file)
        val type = mime ?: context.contentResolver.getType(uri) ?: "application/octet-stream"
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, type)
        val packages = context.packageManager
        val viewers = packages.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
        val resolver = packages.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
        // The temporary read grants live with the receiving Android activity stack.
        (viewers + listOfNotNull(resolver)).asSequence()
          .map { it.activityInfo.applicationInfo.uid }
          .distinct()
          .any { uid ->
            uid != Process.myUid() &&
              context.checkUriPermission(uri, Process.myPid(), uid, Intent.FLAG_GRANT_READ_URI_PERMISSION) ==
              PackageManager.PERMISSION_GRANTED
          }
      }).also { sharedCache = it }

    fun attachmentUri(context: Context, file: File) =
      FileProvider.getUriForFile(context, "${context.packageName}.attachment-files", file)
  }
}
