package io.github.shadowuta.multica.preview.focus

import android.content.res.Resources
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.ImageDecoder
import android.graphics.Movie
import android.graphics.PixelFormat
import android.graphics.drawable.Animatable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.SystemClock
import java.io.File
import kotlin.math.max

internal fun mediaSampleSize(width: Int, height: Int): Int {
  require(width > 0 && height > 0 && width.toLong() * height <= 120_000_000)
  var sample = 1
  while (max(width, height) / sample > 2048) sample *= 2
  return sample
}

internal fun decodeMediaImage(file: File, resources: Resources): Drawable {
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
    return ImageDecoder.decodeDrawable(ImageDecoder.createSource(file)) { decoder, info, _ ->
      decoder.setTargetSampleSize(mediaSampleSize(info.size.width, info.size.height))
    }
  }
  val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeFile(file.path, options)
  options.inSampleSize = mediaSampleSize(options.outWidth, options.outHeight)
  if (options.outMimeType == "image/gif") {
    // Movie cannot subsample frames on API 24–27.
    require(options.inSampleSize == 1)
    return LegacyGif(requireNotNull(Movie.decodeFile(file.path)))
  }
  options.inJustDecodeBounds = false
  return BitmapDrawable(resources, requireNotNull(BitmapFactory.decodeFile(file.path, options)))
}

@Suppress("DEPRECATION")
private class LegacyGif(private val movie: Movie) : Drawable(), Animatable {
  private var started = 0L
  private val update = Runnable { invalidateSelf() }
  override fun getIntrinsicWidth() = movie.width()
  override fun getIntrinsicHeight() = movie.height()
  override fun draw(canvas: Canvas) {
    val duration = movie.duration().coerceAtLeast(1)
    movie.setTime(((SystemClock.uptimeMillis() - started) % duration).toInt())
    val checkpoint = canvas.save()
    canvas.translate(bounds.left.toFloat(), bounds.top.toFloat())
    canvas.scale(bounds.width().toFloat() / intrinsicWidth, bounds.height().toFloat() / intrinsicHeight)
    movie.draw(canvas, 0f, 0f)
    canvas.restoreToCount(checkpoint)
    if (isRunning) scheduleSelf(update, SystemClock.uptimeMillis() + 32)
  }
  override fun start() { started = SystemClock.uptimeMillis(); invalidateSelf() }
  override fun stop() { started = 0; unscheduleSelf(update) }
  override fun isRunning() = started != 0L
  override fun setAlpha(alpha: Int) = Unit
  override fun setColorFilter(filter: ColorFilter?) = Unit
  @Deprecated("Deprecated in Android") override fun getOpacity() = PixelFormat.TRANSLUCENT
}
