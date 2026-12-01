package io.github.shadowuta.multica.preview.focus

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class AttachmentDocumentTest {
  @Test fun binarySelectionKeepsExactBytesAtLimitAndRejectsOversize() {
    val bytes = ByteArray(2 * 65536 + 9) { it.toByte() }
    val output = ByteArrayOutputStream()
    assertEquals(bytes.size.toLong(), boundedCopy(ByteArrayInputStream(bytes), output, bytes.size.toLong()) { true })
    assertArrayEquals(bytes, output.toByteArray())
    val rejected = ByteArrayOutputStream()
    assertThrows(AttachmentLimit::class.java) {
      boundedCopy(ByteArrayInputStream(bytes), rejected, bytes.size.toLong() - 1) { true }
    }
    assertEquals(2 * 65536, rejected.size())
  }

  @Test fun cancellationStopsBeforeAnotherChunk() {
    val output = ByteArrayOutputStream()
    assertThrows(IOException::class.java) {
      boundedCopy(ByteArrayInputStream(ByteArray(2 * 65536)), output, MAX_ATTACHMENT_BYTES) { output.size() == 0 }
    }
    assertEquals(65536, output.size())
  }

  @Test fun displayNamesAndMimeTypesWorkInMultipartHeaders() {
    assertEquals("hello 世界.pdf", documentName(" hello 世界.pdf "))
    assertEquals("a_b_c_d_e", documentName("a/b\\c\"d\ne"))
    assertEquals("attachment", documentName(".."))
    val emoji = "🔶".repeat(200)
    assertEquals("🔶".repeat(160), documentName(emoji))
    assertEquals("image/jpeg", documentMime("Image/JPEG; encoding=x"))
    assertEquals("application/octet-stream", documentMime("text/html\r\nX-Test: value"))
  }
}
