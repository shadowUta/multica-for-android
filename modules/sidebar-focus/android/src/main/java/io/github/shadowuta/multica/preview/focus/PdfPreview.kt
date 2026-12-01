package io.github.shadowuta.multica.preview.focus

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.roundToInt

internal fun renderPdf(file: File, position: Int): Map<String, Any> {
  return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
    PdfRenderer(descriptor).use { renderer ->
      require(position in 0 until renderer.pageCount)
      renderer.openPage(position).use { page ->
        require(page.width > 0 && page.height > 0)
        val scale = 1800.0 / maxOf(page.width, page.height)
        val width = maxOf(1, (page.width * scale).roundToInt())
        val height = maxOf(1, (page.height * scale).roundToInt())
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        try {
          bitmap.eraseColor(Color.WHITE)
          page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
          val jpeg = ByteArrayOutputStream().use { output ->
            check(bitmap.compress(Bitmap.CompressFormat.JPEG, 88, output))
            Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
          }
          val text = if (Build.VERSION.SDK_INT >= 35) runCatching {
            page.textContents.asSequence().map { it.text }.take(2000).joinToString("\n").take(40_000)
          }.getOrDefault("") else ""
          mapOf("total" to renderer.pageCount, "image" to "data:image/jpeg;base64,$jpeg",
            "ratio" to width.toDouble() / height, "text" to text, "title" to "")
        } finally { bitmap.recycle() }
      }
    }
  }
}
