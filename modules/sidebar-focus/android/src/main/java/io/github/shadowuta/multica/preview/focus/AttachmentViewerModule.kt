package io.github.shadowuta.multica.preview.focus

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.provider.Settings
import android.system.ErrnoException
import android.system.OsConstants
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

class AttachmentViewerModule : Module() {
  private class Transfer(val call: Call) {
    @Volatile var response: Response? = null
  }

  private val transfers = ConcurrentHashMap<String, Transfer>()
  private data class Export(val file: File, val destination: Uri)
  private val exports = ConcurrentHashMap<String, Export>()
  private val officePages = ConcurrentHashMap<String, List<OfficePage>>()
  private val client = OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .readTimeout(30, TimeUnit.SECONDS)
    .callTimeout(5, TimeUnit.MINUTES)
    .build()

  private val lifecycle = Any()
  private var destroyed = false
  private val owner = AttachmentCache.Owner()
  private val cache = lazy { viewerCache(requireNotNull(appContext.reactContext).applicationContext) }

  private fun activeCache() = synchronized(lifecycle) {
    check(!destroyed)
    cache.value
  }

  private fun destroy() {
    synchronized(lifecycle) {
      destroyed = true
      transfers.keys.forEach(::close)
      exports.clear()
      officePages.clear()
      if (cache.isInitialized()) cache.value.close(owner)
    }
  }

  private fun close(id: String) {
    val transfer = transfers.remove(id) ?: return
    transfer.call.cancel()
    runCatching { transfer.response?.close() }
  }

  override fun definition() = ModuleDefinition {
    Name("MulticaAttachmentViewer")

    View(AttachmentMediaView::class) {
      Events("onMediaError")
      Prop("source") { view: AttachmentMediaView, source: Map<String, String> ->
        val file = runCatching { activeCache().stagedFile(owner, requireNotNull(source["handle"])) }.getOrNull()
        view.setSource(file, source["kind"])
      }
      OnViewDestroys { view -> view.release() }
    }

    OnDestroy { destroy() }

    Function("begin") { url: String, headers: Map<String, String> ->
      val target = url.toHttpUrl()
      require(target.isHttps && target.username.isEmpty() && target.password.isEmpty())
      val request = Request.Builder().url(target)
      headers.forEach { (name, value) -> request.header(name, value) }
      val id = UUID.randomUUID().toString()
      synchronized(lifecycle) {
        check(!destroyed)
        transfers[id] = Transfer(client.newCall(request.build()))
      }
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
          activeCache().stage(owner, id, size.toLong()) { directory ->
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
          val canClear = if (error is AttachmentDiskSpace) error.canClearViewed
          else cache.isInitialized() && cache.value.hasViewedBytes()
          val code = if (canClear) "ERR_ATTACHMENT_DISK_SPACE_CAN_CLEAR" else "ERR_ATTACHMENT_DISK_SPACE"
          throw CodedException(code, "Insufficient space for attachment", error)
        }
        throw error
      }
    }

    Function("close") { id: String -> close(id) }
    Function("localUri") { id: String -> Uri.fromFile(activeCache().stagedFile(owner, id)).toString() }
    AsyncFunction("documentPage") { id: String, format: String, page: Int ->
      val file = activeCache().stagedFile(owner, id)
      if (format == "pdf") renderPdf(file, page)
      else {
        val pages = officePages[id] ?: OfficePreview.read(file, format).also {
          synchronized(lifecycle) {
            activeCache().stagedFile(owner, id)
            officePages[id] = it
          }
        }
        val current = pages[page]
        mapOf("total" to pages.size, "title" to current.title, "text" to current.text)
      }
    }
    Function("beginExport") { id: String, destination: String ->
      val uri = Uri.parse(destination)
      require(uri.scheme == "content")
      val export = Export(activeCache().stagedFile(owner, id), uri)
      val key = UUID.randomUUID().toString()
      synchronized(lifecycle) { check(!destroyed); exports[key] = export }
      key
    }
    Function("cancelExport") { id: String -> exports.remove(id); Unit }
    AsyncFunction("exportResult") { id: String ->
      val export = requireNotNull(exports[id])
      try {
        val resolver = requireNotNull(appContext.reactContext).contentResolver
        val size = export.file.length()
        export.file.inputStream().use { input ->
          // ACTION_CREATE_DOCUMENT normally creates a distinct, empty document. Check before
          // opening a provider for writing; a provider can also return an existing document.
          val knownSize = resolver.query(export.destination, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { row ->
            if (!row.moveToFirst() || row.isNull(0)) null else row.getLong(0)
          }
          if (knownSize != null && knownSize > 0) error("Choose a new document")
          check(exports[id] === export)
          val descriptor = try {
            requireNotNull(resolver.openFileDescriptor(export.destination, "rw"))
          } catch (error: FileNotFoundException) {
            // Some cloud providers expose a write-only pipe for a newly created document.
            if (knownSize != 0L) throw error
            requireNotNull(resolver.openFileDescriptor(export.destination, "w"))
          }
          descriptor.use {
            val statSize = it.statSize
            check(statSize == 0L || (statSize < 0 && knownSize == 0L)) { "Choose an empty document" }
            val output = ParcelFileDescriptor.AutoCloseOutputStream(it)
            try {
              check(boundedCopy(input, output, size) { exports[id] === export } == size)
              output.flush()
              check(exports[id] === export)
            } catch (error: Exception) {
              // Restore the verified empty destination when the provider is seekable.
              runCatching { output.channel.truncate(0) }
              runCatching { descriptor.closeWithError("Attachment copy interrupted") }
              throw error
            } finally {
              output.close()
            }
          }
        }
      } finally {
        exports.remove(id)
      }
    }
    Function("discard") { id: String ->
      require(UUID.fromString(id).toString() == id)
      synchronized(lifecycle) {
        officePages.remove(id)
        if (cache.isInitialized()) cache.value.discard(owner, id)
      }
    }

    AsyncFunction("clearViewed") {
      val context = requireNotNull(appContext.reactContext).applicationContext
      activeCache().clearViewer { file ->
        revokeAttachmentRead(context, file)
      }
    }

    Function("open") { id: String, rawMime: String ->
      val activity = requireNotNull(appContext.currentActivity)
      val mime = rawMime.substringBefore(';').trim().lowercase()
        .takeIf { it.matches(Regex("[a-z0-9.+-]+/[a-z0-9.+-]+")) && it != "application/vnd.android.package-archive" }
        ?: "application/octet-stream"
      activeCache().open(owner, id) { file ->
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
    fun viewerCache(context: Context): AttachmentCache {
      sharedCache?.let { return it }
      val boot = runCatching { Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1) }
        .getOrNull()?.takeIf { it >= 0 }
      val marker = context.getSharedPreferences("attachment-viewer-boot", Context.MODE_PRIVATE)
      val recorded = marker.getInt("firstBoot", -1).takeIf { it >= 0 }
      val legacyBoot = recorded ?: boot?.takeIf { marker.edit().putInt("firstBoot", it).commit() }
      return AttachmentCache(context.cacheDir, context.filesDir, boot, legacyBoot).also { sharedCache = it }
    }

  }
}
