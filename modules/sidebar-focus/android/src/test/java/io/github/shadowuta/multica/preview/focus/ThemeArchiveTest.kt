package io.github.shadowuta.multica.preview.focus

import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.assertEquals
import org.junit.Test

class ThemeArchiveTest {
  private fun theme(vararg files: Pair<String, String>): ByteArray {
    val out = ByteArrayOutputStream()
    ZipOutputStream(out).use { zip -> files.forEach { (path, text) ->
      zip.putNextEntry(ZipEntry(path)); zip.write(text.toByteArray()); zip.closeEntry()
    } }
    return out.toByteArray()
  }
  @Test fun readsMatchingManifestAndStyleInsideOneFolder() {
    val archive = theme("pack/manifest.json" to "{}", "pack/theme.css" to "#ink", "pack/thumb.png" to "image")
    assertEquals(mapOf("manifest" to "{}", "css" to "#ink"), readThemeArchive(archive.inputStream()))
  }
  @Test(expected = IllegalArgumentException::class) fun enforcesExpandedSizeForEveryEntry() {
    val archive = theme("manifest.json" to "{}", "theme.css" to "x", "preview.png" to "a".repeat(THEME_LIMIT))
    readThemeArchive(archive.inputStream())
  }
}
