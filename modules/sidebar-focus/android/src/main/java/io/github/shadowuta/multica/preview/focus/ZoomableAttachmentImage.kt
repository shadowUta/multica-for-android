package io.github.shadowuta.multica.preview.focus

import android.content.Context
import android.graphics.Matrix
import android.graphics.drawable.Drawable
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.widget.ImageView

internal class ZoomableAttachmentImage(context: Context, private val onZoom: (Float) -> Unit) : ImageView(context) {
  private val viewport = ImageViewport()
  private val transform = Matrix()
  private val pinch = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
    override fun onScale(detector: ScaleGestureDetector): Boolean {
      zoomTo(viewport.zoom * detector.scaleFactor, detector.focusX, detector.focusY)
      return true
    }
  }).apply { isQuickScaleEnabled = false }
  private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent) = true
    override fun onSingleTapConfirmed(e: MotionEvent) = performClick()
    override fun onDoubleTap(e: MotionEvent): Boolean {
      zoomTo(if (viewport.zoom > 1.01f) 1f else 2f, e.x, e.y)
      return true
    }
    override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
      if (!pinch.isInProgress && e2.pointerCount == 1 && viewport.zoom > 1f) {
        viewport.pan(-distanceX, -distanceY)
        applyTransform()
      }
      return true
    }
  })

  init {
    scaleType = ScaleType.MATRIX
    contentDescription = "图片预览"
  }

  fun display(image: Drawable) {
    setImageDrawable(image)
    resize()
  }
  fun zoomBy(factor: Float) = zoomTo(viewport.zoom * factor)

  fun zoomTo(value: Float, x: Float = width / 2f, y: Float = height / 2f) {
    viewport.zoomTo(value, x, y)
    applyTransform()
    onZoom(viewport.zoom)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    resize()
  }

  private fun resize() {
    val image = drawable ?: return
    viewport.resize(width, height, image.intrinsicWidth, image.intrinsicHeight)
    applyTransform()
  }

  private fun applyTransform() {
    transform.setScale(viewport.scale, viewport.scale)
    transform.postTranslate(viewport.left, viewport.top)
    imageMatrix = transform
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    pinch.onTouchEvent(event)
    gestures.onTouchEvent(event)
    return true
  }

  override fun performClick(): Boolean {
    super.performClick()
    return true
  }
}
