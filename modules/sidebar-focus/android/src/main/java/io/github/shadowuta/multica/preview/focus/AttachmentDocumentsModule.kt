package io.github.shadowuta.multica.preview.focus

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.CancellationSignal
import android.provider.OpenableColumns
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.Serializable
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okio.BufferedSink

internal const val MAX_ATTACHMENT_BYTES = 100L * 1024 * 1024
private const val MAX_PICKED_BYTES = 256L * 1024 * 1024
private const val MAX_RESPONSE_BYTES = 64L * 1024

internal fun boundedCopy(input: InputStream, output: OutputStream, limit: Long, active: () -> Boolean): Long {
  val buffer = ByteArray(64 * 1024)
  var total = 0L
  while (active()) {
    val count = input.read(buffer)
    if (count == -1) return total
    if (count > limit - total) throw AttachmentLimit()
    output.write(buffer, 0, count)
    total += count
  }
  throw IOException("Transfer cancelled")
}

internal class AttachmentLimit : IOException()

internal fun documentName(value: String?): String {
  val safe = value.orEmpty().replace(Regex("[/\\\\\"\\p{Cntrl}]"), "_").trim()
  if (safe.isEmpty() || safe == "." || safe == "..") return "attachment"
  // Avoid breaking a supplementary Unicode character in a long display name.
  return safe.substring(0, safe.offsetByCodePoints(0, minOf(160, safe.codePointCount(0, safe.length))))
}

internal fun documentMime(value: String?): String = value?.substringBefore(';')?.trim()?.lowercase()
  ?.takeIf { it.matches(Regex("[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+")) } ?: "application/octet-stream"

private data class DocumentRequest(val name: String? = null, val mime: String = "*/*", val multiple: Boolean = false) : Serializable

private class DocumentContract : AppContextActivityResultContract<DocumentRequest, List<Uri>> {
  override fun createIntent(context: Context, input: DocumentRequest): Intent =
    Intent(if (input.name == null) Intent.ACTION_OPEN_DOCUMENT else Intent.ACTION_CREATE_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = input.mime
      if (input.multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
      input.name?.let { putExtra(Intent.EXTRA_TITLE, it) }
    }

  override fun parseResult(input: DocumentRequest, resultCode: Int, intent: Intent?): List<Uri> {
    if (resultCode != Activity.RESULT_OK || intent == null) return emptyList()
    val clip = intent.clipData
    return if (input.multiple && clip != null) (0 until minOf(17, clip.itemCount)).mapNotNull { clip.getItemAt(it).uri }.distinct()
    else listOfNotNull(intent.data)
  }
}

class AttachmentDocumentsModule : Module() {
  private data class Pick(val file: File, val name: String, val mime: String)
  private val picks = ConcurrentHashMap<String, Pick>()
  private val selections = ConcurrentHashMap<String, CancellationSignal>()
  private val calls = ConcurrentHashMap<String, Call>()
  private val skillDestinations = ConcurrentHashMap<String, Uri>()
  private val chooserBusy = AtomicBoolean(false)
  private val lifecycle = Any()
  @Volatile private var closed = false
  private lateinit var picker: AppContextActivityResultLauncher<DocumentRequest, List<Uri>>
  private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
    .retryOnConnectionFailure(false).callTimeout(5, TimeUnit.MINUTES).build()
  private val folder = lazy {
    val context = requireNotNull(appContext.reactContext)
    newSelectionDirectory(context.cacheDir)
  }

  private suspend fun choose(request: DocumentRequest): List<Uri> {
    check(!closed && ::picker.isInitialized)
    val uris = withContext(Dispatchers.Main.immediate) { picker.launch(request) }
    val context = requireNotNull(appContext.reactContext)
    require(uris.all { it.scheme == "content" && !it.authority.isNullOrBlank() && !it.authority!!.startsWith(context.packageName + ".") })
    return uris
  }

  private suspend fun pickDocuments(id: String, multiple: Boolean): List<Map<String, Any>> {
    val cancel = requireNotNull(selections[id])
    if (!chooserBusy.compareAndSet(false, true)) {
      selections.remove(id)
      error("Document picker is busy")
    }
    val staged = mutableListOf<Map<String, Any>>()
    try {
      val uris = choose(DocumentRequest(multiple = multiple))
      if (uris.size > 16) throw AttachmentLimit()
      withContext(Dispatchers.IO) {
        for (uri in uris) staged.add(stage(uri, cancel))
        cancel.throwIfCanceled()
      }
      return staged
    } catch (error: Exception) {
      staged.forEach { file -> picks.remove(file["id"] as String)?.file?.delete() }
      if (error is AttachmentLimit) throw CodedException("ERR_ATTACHMENT_PICK_LIMIT", "Selection exceeds the attachment limit", error)
      throw error
    } finally {
      selections.remove(id)
      chooserBusy.set(false)
    }
  }

  private fun stage(uri: Uri, cancel: CancellationSignal): Map<String, Any> {
    val directory = synchronized(lifecycle) { check(!closed); folder.value }
    val resolver = requireNotNull(appContext.reactContext).contentResolver
    var name = "attachment"
    var declaredSize: Long? = null
    cancel.throwIfCanceled()
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null, cancel)?.use { row ->
      if (row.moveToFirst()) {
        row.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { name = documentName(row.getString(it)) }
        row.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !row.isNull(it) }?.let { declaredSize = row.getLong(it) }
      }
    }
    directory.listFiles()?.filter { !picks.containsKey(it.name) }?.forEach { it.delete() }
    val retained = directory.listFiles() ?: throw IOException("Cannot read selection cache")
    val limit = minOf(MAX_ATTACHMENT_BYTES, MAX_PICKED_BYTES - retained.sumOf { it.length() })
    if ((declaredSize ?: 0) > limit || retained.size >= 16) throw AttachmentLimit()
    val mime = documentMime(resolver.getType(uri))
    val id = UUID.randomUUID().toString()
    val file = File(directory, id)
    try {
      val size = requireNotNull(resolver.openAssetFileDescriptor(uri, "r", cancel)).use { descriptor ->
        descriptor.createInputStream().use { input ->
          cancel.setOnCancelListener { runCatching { input.close() } }
          try {
            file.outputStream().use { output -> boundedCopy(input, output, limit) { !closed && !cancel.isCanceled } }
          } finally {
            cancel.setOnCancelListener(null)
          }
        }
      }
      if (declaredSize?.takeIf { it >= 0 }?.let { it != size } == true) throw IOException("Document changed during selection")
      synchronized(lifecycle) { check(!closed); cancel.throwIfCanceled(); picks[id] = Pick(file, name, mime) }
      return mapOf("id" to id, "name" to name, "mime" to mime, "size" to size.toDouble())
    } catch (error: Exception) {
      file.delete()
      throw error
    }
  }

  override fun definition() = ModuleDefinition {
    Name("MulticaAttachmentDocuments")
    RegisterActivityContracts { picker = registerForActivityResult(DocumentContract()) }

    Function("beginPick") {
      val id = UUID.randomUUID().toString()
      synchronized(lifecycle) { check(!closed); selections[id] = CancellationSignal() }
      id
    }
    Function("cancelPick") { id: String -> selections.remove(id)?.cancel(); Unit }
    AsyncFunction("pick") Coroutine { id: String -> pickDocuments(id, false).singleOrNull() }
    AsyncFunction("pickMany") Coroutine { id: String -> pickDocuments(id, true) }

    AsyncFunction("chooseDestination") Coroutine { name: String, mime: String ->
      check(chooserBusy.compareAndSet(false, true))
      try {
        choose(DocumentRequest(documentName(name), documentMime(mime))).singleOrNull()?.toString()
      } finally {
        chooserBusy.set(false)
      }
    }

    Function("discard") { id: String -> picks.remove(id)?.file?.delete(); Unit }
    AsyncFunction("readPickedTheme") Coroutine { id: String ->
      val selected = requireNotNull(picks[id])
      require(selected.file.length() in 1..THEME_LIMIT.toLong())
      withContext(Dispatchers.IO) { selected.file.inputStream().use { readThemeArchive(it) } }
    }
    AsyncFunction("unpackTheme") Coroutine { bytes: ByteArray ->
      require(bytes.size in 1..THEME_LIMIT)
      withContext(Dispatchers.IO) { bytes.inputStream().use { readThemeArchive(it) } }
    }

    AsyncFunction("chooseSkillDestination") Coroutine { name: String ->
      check(chooserBusy.compareAndSet(false, true))
      try {
        val uri = choose(DocumentRequest(documentName(name), "application/zip")).singleOrNull()
        uri?.let { UUID.randomUUID().toString().also { key -> skillDestinations[key] = it } }
      } finally {
        chooserBusy.set(false)
      }
    }
    Function("cancelSkillExport") { id: String -> skillDestinations.remove(id); Unit }
    AsyncFunction("saveSkillZip") Coroutine { id: String, files: Map<String, String> ->
      val uri = requireNotNull(skillDestinations[id])
      val resolver = requireNotNull(appContext.reactContext).contentResolver
      try {
        withContext(Dispatchers.IO) {
          check(!closed && skillDestinations.containsKey(id))
          requireNotNull(resolver.openOutputStream(uri, "wt")).use { output ->
            writeSkillZip(output, files) { !closed && skillDestinations.containsKey(id) }
          }
        }
      } finally {
        skillDestinations.remove(id)
      }
    }

    Function("beginUpload") { url: String, headers: Map<String, String>, id: String, target: Map<String, String> ->
      val picked = requireNotNull(picks[id])
      val endpoint = url.toHttpUrl()
      require(endpoint.isHttps && endpoint.username.isEmpty() && endpoint.password.isEmpty() &&
        endpoint.query == null && endpoint.fragment == null)
      val parts = MultipartBody.Builder().setType(MultipartBody.FORM)
      var fileField = "file"
      if (endpoint.encodedPath == "/api/upload-file") {
        val field = target.entries.single()
        require(field.key in setOf("issue_id", "chat_session_id") && field.value.matches(Regex("[A-Za-z0-9_-]+")))
        parts.addFormDataPart(field.key, field.value)
      } else if (endpoint.encodedPath == "/api/skills/import") {
        val strategy = target["on_conflict"]
        require(target.size == 1 && strategy in setOf("fail", "overwrite", "rename", "skip") &&
          headers["Authorization"]?.startsWith("Bearer ") == true && !headers["X-Workspace-Slug"].isNullOrBlank() &&
          picked.file.length() in 1L..(16L * 1024 * 1024))
        parts.addFormDataPart("on_conflict", requireNotNull(strategy))
      } else if (target.containsKey("plugin_workspace_id")) {
        val workspace = requireNotNull(target["plugin_workspace_id"])
        require(target.size == 1 && workspace.matches(Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")) &&
          endpoint.encodedPath == "/api/workspaces/$workspace/plugins/packages" &&
          headers["Authorization"]?.startsWith("Bearer ") == true && !headers["X-Workspace-Slug"].isNullOrBlank() &&
          picked.file.length() in 1L..(2L * 1024 * 1024))
        fileField = "bundle"
      } else {
        val uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
        require(endpoint.encodedPath.matches(Regex("/api/member-chat/rooms/$uuid/files")) && target.isEmpty() &&
          headers["Idempotency-Key"]?.matches(Regex(uuid)) == true &&
          headers["Authorization"]?.startsWith("Bearer ") == true && !headers["X-Workspace-Slug"].isNullOrBlank() &&
          picked.file.length() <= MAX_ATTACHMENT_BYTES)
      }
      val multipart = parts.addFormDataPart(fileField, picked.name, picked.file.asRequestBody(picked.mime.toMediaType())).build()
      val once = object : RequestBody() {
        override fun contentType() = multipart.contentType()
        override fun contentLength() = multipart.contentLength()
        override fun isOneShot() = true
        override fun writeTo(sink: BufferedSink) = multipart.writeTo(sink)
      }
      val request = Request.Builder().url(endpoint).post(once)
      headers.forEach { (name, value) ->
        if (!name.equals("Content-Type", ignoreCase = true)) request.header(name, value)
      }
      val key = UUID.randomUUID().toString()
      synchronized(lifecycle) {
        check(!closed)
        calls[key] = client.newCall(request.build())
      }
      key
    }

    AsyncFunction("uploadResult") { id: String ->
      val call = requireNotNull(calls[id])
      try {
        call.execute().use { reply ->
          val source = reply.body?.source()
          if (call.request().url.encodedPath == "/api/skills/import" && reply.code in listOf(200, 201, 409) && source != null) {
            return@use mapOf("status" to reply.code, "text" to skillImportReceipt(source))
          }
          if (source != null && source.request(MAX_RESPONSE_BYTES + 1)) throw IOException("Response exceeds limit")
          mapOf("status" to reply.code, "text" to (source?.readUtf8() ?: ""))
        }
      } finally {
        calls.remove(id)
      }
    }
    Function("cancelUpload") { id: String -> calls.remove(id)?.cancel() }
    OnDestroy {
      synchronized(lifecycle) {
        closed = true
        selections.values.forEach { it.cancel() }
        selections.clear()
        calls.values.forEach { it.cancel() }
        calls.clear()
        skillDestinations.clear()
        picks.clear()
        if (folder.isInitialized()) folder.value.deleteRecursively()
      }
    }
  }

  private companion object {
    private var processDirectory: File? = null
    @Synchronized fun newSelectionDirectory(cacheDir: File): File {
      val process = processDirectory ?: File(cacheDir, "attachment-picks").let { base ->
        // A killed process loses the handles, so none of its selections can be reused.
        if (base.exists() && !base.deleteRecursively()) throw IOException("Cannot clear old selections")
        File(base, UUID.randomUUID().toString()).also { processDirectory = it }
      }
      return File(process, UUID.randomUUID().toString()).also { check(it.mkdirs()) }
    }
  }
}
