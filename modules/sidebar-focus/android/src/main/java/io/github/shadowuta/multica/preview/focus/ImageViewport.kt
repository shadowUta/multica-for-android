package io.github.shadowuta.multica.preview.focus

import kotlin.math.min

/** Transforms drawable coordinates into the image area, with zoom relative to fit-to-screen. */
internal class ImageViewport {
  var zoom = 1f
    private set
  var scale = 1f
    private set
  var left = 0f
    private set
  var top = 0f
    private set
  private var width = 0
  private var height = 0
  private var imageWidth = 0
  private var imageHeight = 0

  fun resize(width: Int, height: Int, imageWidth: Int, imageHeight: Int) {
    if (minOf(width, height, imageWidth, imageHeight) <= 0) return
    val sameImage = this.imageWidth == imageWidth && this.imageHeight == imageHeight
    val centerX = if (sameImage) (this.width / 2f - left) / scale else imageWidth / 2f
    val centerY = if (sameImage) (this.height / 2f - top) / scale else imageHeight / 2f
    this.width = width
    this.height = height
    this.imageWidth = imageWidth
    this.imageHeight = imageHeight
    if (!sameImage) zoom = 1f
    scale = min(width.toFloat() / imageWidth, height.toFloat() / imageHeight) * zoom
    position(width / 2f - centerX * scale, height / 2f - centerY * scale)
  }

  fun zoomTo(value: Float, focusX: Float = width / 2f, focusY: Float = height / 2f) {
    if (imageWidth == 0 || !value.isFinite()) return
    val next = value.coerceIn(1f, MAX_ZOOM)
    val factor = next / zoom
    zoom = next
    scale *= factor
    position(focusX - (focusX - left) * factor, focusY - (focusY - top) * factor)
  }

  fun pan(dx: Float, dy: Float) = position(left + dx, top + dy)

  private fun position(x: Float, y: Float) {
    left = clamp(x, width - imageWidth * scale)
    top = clamp(y, height - imageHeight * scale)
  }

  private fun clamp(value: Float, spare: Float) = if (spare >= 0) spare / 2 else value.coerceIn(spare, 0f)

  companion object { const val MAX_ZOOM = 8f }
}
