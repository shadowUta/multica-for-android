package io.github.shadowuta.multica.preview.focus

import java.io.DataInputStream
import java.io.File
import java.io.IOException

internal fun isVideoContainer(file: File): Boolean {
  val header = ByteArray(12)
  try {
    DataInputStream(file.inputStream()).use { it.readFully(header) }
  } catch (_: IOException) {
    return false
  }
  val box = String(header, 4, 4, Charsets.US_ASCII)
  if (box in setOf("ftyp", "moov", "mdat", "wide", "free")) return true
  val ebml = byteArrayOf(0x1a, 0x45, 0xdf.toByte(), 0xa3.toByte())
  return ebml.indices.all { header[it] == ebml[it] }
}
