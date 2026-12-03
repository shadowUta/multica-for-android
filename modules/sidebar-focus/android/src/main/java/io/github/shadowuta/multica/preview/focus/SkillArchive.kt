package io.github.shadowuta.multica.preview.focus

import android.util.JsonReader
import java.io.IOException
import java.io.InputStreamReader
import java.io.OutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import okio.Source
import okio.Buffer
import okio.ForwardingSource
import okio.buffer
import org.json.JSONObject

internal fun writeSkillZip(output: OutputStream, files: Map<String, String>, active: () -> Boolean) {
  require(files.size in 1..513 && files.containsKey("SKILL.md"))
  var total = 0L
  ZipOutputStream(output.buffered()).use { zip ->
    for ((path, content) in files) {
      require(path.isNotEmpty() && !path.contains('\\') && !path.contains(':') &&
        path.none { it.isISOControl() } && path.split('/').none { it.isEmpty() || it == "." || it == ".." } &&
        (path == "SKILL.md" || !path.substringAfterLast('/').equals("SKILL.md", ignoreCase = true)))
      val bytes = content.toByteArray(Charsets.UTF_8)
      require(bytes.size <= 1024 * 1024)
      if (path != "SKILL.md") total += bytes.size
      require(total <= 8 * 1024 * 1024)
      if (!active()) throw IOException("Export cancelled")
      zip.putNextEntry(ZipEntry(path))
      for (offset in bytes.indices step 65536) {
        if (!active()) throw IOException("Export cancelled")
        zip.write(bytes, offset, minOf(65536, bytes.size - offset))
      }
      zip.closeEntry()
    }
    if (!active()) throw IOException("Export cancelled")
  }
}

// The import endpoint echoes every file. Only return the receipt to JavaScript.
internal fun skillImportReceipt(body: Source): String {
  val capped = object : ForwardingSource(body) {
    private var count = 0L
    override fun read(sink: Buffer, byteCount: Long): Long {
      val size = super.read(sink, byteCount)
      if (size > 0) count += size
      if (count > 64 * 1024 * 1024) throw IOException("Import response exceeds limit")
      return size
    }
  }
  return JsonReader(InputStreamReader(capped.buffer().inputStream(), Charsets.UTF_8)).use { reader ->
    val receipt = JSONObject()
    reader.beginObject()
    while (reader.hasNext()) {
      when (val key = reader.nextName()) {
        "status" -> receipt.put(key, reader.nextString())
        "skill", "existing_skill" -> {
          val identity = JSONObject()
          reader.beginObject()
          while (reader.hasNext()) {
            when (val field = reader.nextName()) {
              "id", "workspace_id", "name", "created_by" -> {
                if (reader.peek() == android.util.JsonToken.STRING) identity.put(field, reader.nextString())
                else reader.skipValue()
              }
              "can_overwrite" -> identity.put(field, reader.nextBoolean())
              else -> reader.skipValue()
            }
          }
          reader.endObject()
          receipt.put(key, identity)
        }
        else -> reader.skipValue()
      }
    }
    reader.endObject()
    receipt.toString()
  }
}
