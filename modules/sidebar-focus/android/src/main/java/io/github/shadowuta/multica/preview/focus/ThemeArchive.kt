package io.github.shadowuta.multica.preview.focus

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.util.zip.ZipInputStream

internal const val THEME_LIMIT = 1024 * 1024
internal fun readThemeArchive(input: InputStream): Map<String, String> {
  val files = mutableMapOf<String, String>()
  val buffer = ByteArray(8192)
  var count = 0
  var total = 0
  ZipInputStream(input).use { archive ->
    while (true) {
      val entry = archive.nextEntry ?: break
      require(++count <= 128)
      val path = entry.name
      require(path.length <= 256 && !path.startsWith("/") && !path.contains('\\') && ".." !in path.split('/'))
      val keep = !path.startsWith("__MACOSX/") && path.substringAfterLast('/') in setOf("manifest.json", "theme.css")
      val out = if (keep) ByteArrayOutputStream() else null
      while (true) {
        val length = archive.read(buffer)
        if (length < 0) break
        total += length
        require(total <= THEME_LIMIT)
        out?.write(buffer, 0, length)
      }
      if (out != null) {
        require(!files.containsKey(path))
        files[path] = out.toString("UTF-8")
      }
    }
  }
  val manifest = files.keys.single { it.substringAfterLast('/') == "manifest.json" }
  val cssPath = manifest.removeSuffix("manifest.json") + "theme.css"
  return mapOf("manifest" to files.getValue(manifest), "css" to files.getValue(cssPath))
}
