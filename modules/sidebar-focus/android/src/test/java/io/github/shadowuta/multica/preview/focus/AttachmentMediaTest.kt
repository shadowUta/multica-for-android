package io.github.shadowuta.multica.preview.focus

import java.io.File
import org.junit.Assert.*
import org.junit.Test

class AttachmentMediaTest {
  @Test fun containerDetectionUsesTheStageBytes() {
    val file = File.createTempFile("stage", ".mp4")
    try {
      file.writeText("#EXTM3U\nsegment.ts")
      assertFalse(isVideoContainer(file))
      file.writeBytes(byteArrayOf(0, 0, 0, 24) + "ftypisom".toByteArray())
      assertTrue(isVideoContainer(file))
      file.writeBytes(byteArrayOf(0x1a, 0x45, 0xdf.toByte(), 0xa3.toByte()) + ByteArray(8))
      assertTrue(isVideoContainer(file))
      file.writeBytes(ByteArray(4))
      assertFalse(isVideoContainer(file))
    } finally { file.delete() }
  }

  @Test fun boundsSampleLargePhotosAndRejectInvalidDimensions() {
    assertEquals(1, mediaSampleSize(180, 320))
    assertEquals(4, mediaSampleSize(6000, 4000))
    assertTrue(runCatching { mediaSampleSize(0, 12) }.isFailure)
    assertTrue(runCatching { mediaSampleSize(40000, 40000) }.isFailure)
  }
}
