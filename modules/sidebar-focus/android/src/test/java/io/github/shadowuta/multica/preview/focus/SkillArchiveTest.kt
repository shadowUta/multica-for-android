package io.github.shadowuta.multica.preview.focus

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.zip.ZipInputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class SkillArchiveTest {
  @Test fun packageCanBeImportedWithExactPrimaryAndSupportingBytes() {
    val files = linkedMapOf("SKILL.md" to "---\nname: Guide\n---\n示例", "references/步骤.md" to "Plan 😀\n", "empty.txt" to "")
    val output = ByteArrayOutputStream()
    writeSkillZip(output, files) { true }
    val actual = mutableMapOf<String, String>()
    ZipInputStream(output.toByteArray().inputStream()).use { archive ->
      while (true) {
        val entry = archive.nextEntry ?: break
        actual[entry.name] = archive.readBytes().toString(Charsets.UTF_8)
      }
    }
    assertEquals(files, actual)
  }
  @Test fun exportHonorsCancellationAndPortablePaths() {
    assertThrows(IOException::class.java) {
      writeSkillZip(ByteArrayOutputStream(), mapOf("SKILL.md" to "body")) { false }
    }
    for (path in listOf("../other.txt", "/root", "nested/SKILL.md", "drive:c", "a\\b")) {
      assertThrows(IllegalArgumentException::class.java) {
        writeSkillZip(ByteArrayOutputStream(), mapOf("SKILL.md" to "", path to "invalid")) { true }
      }
    }
  }
}
