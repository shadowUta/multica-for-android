package io.github.shadowuta.multica.preview.focus

import android.content.Context
import android.graphics.Matrix
import android.graphics.drawable.Drawable
import android.view.GestureDetector
import android.view.MotionEvent
import android.widget.ImageView
import kotlin.math.hypot

internal class ZoomableAttachmentImage(context: Context, private val onZoom: (Float) -> Unit) : ImageView(context) {
  private val viewport = ImageViewport()
  private val transform = Matrix()
  private var multipleFingers = false
  private var span = 0f
  private var focusX = 0f
  private var focusY = 0f
  private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent) = true
    override fun onSingleTapConfirmed(e: MotionEvent) = performClick()
    override fun onDoubleTap(e: MotionEvent): Boolean {
      zoomTo(if (viewport.zoom > 1.01f) 1f else 2f, e.x, e.y)
      return true
    }
    override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
      if (!multipleFingers && viewport.zoom > 1f) {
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
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> multipleFingers = false
      MotionEvent.ACTION_POINTER_DOWN -> {
        if (!multipleFingers) {
          val cancel = MotionEvent.obtain(event)
          cancel.action = MotionEvent.ACTION_CANCEL
          gestures.onTouchEvent(cancel)
          cancel.recycle()
        }
        multipleFingers = true
        trackPinch(event, rebase = true)
      }
      MotionEvent.ACTION_MOVE -> if (multipleFingers && event.pointerCount >= 2) trackPinch(event)
      // When a finger is replaced choose the next span as a baseline, never a zoom step.
      MotionEvent.ACTION_POINTER_UP -> span = 0f
    }
    if (!multipleFingers) gestures.onTouchEvent(event)
    return true
  }

  private fun trackPinch(event: MotionEvent, rebase: Boolean = false) {
    val x0 = event.getX(0)
    val y0 = event.getY(0)
    val x1 = event.getX(1)
    val y1 = event.getY(1)
    val x = (x0 + x1) / 2f
    val y = (y0 + y1) / 2f
    val next = hypot(x1 - x0, y1 - y0)
    if (!rebase && span >= context.dp(8) && next >= context.dp(8)) {
      viewport.zoomTo(viewport.zoom * next / span, focusX, focusY)
      viewport.pan(x - focusX, y - focusY)
      applyTransform()
      onZoom(viewport.zoom)
    }
    span = next
    focusX = x
    focusY = y
  }

  override fun performClick(): Boolean {
    super.performClick()
    return true
  }
}
