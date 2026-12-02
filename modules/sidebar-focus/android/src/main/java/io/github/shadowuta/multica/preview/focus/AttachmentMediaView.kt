package io.github.shadowuta.multica.preview.focus

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.Animatable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.Future
import kotlin.math.roundToInt

class AttachmentMediaView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onMediaError by EventDispatcher()
  private val main = Handler(Looper.getMainLooper())
  private var generation = 0
  private var decoding: Future<*>? = null
  private var animation: Animatable? = null
  private var video: AttachmentVideoPlayer? = null
  private var source: Pair<File, String>? = null
  private var opened = false

  init {
    orientation = VERTICAL
    setBackgroundColor(Color.BLACK)
  }

  fun setSource(file: File?, kind: String?) {
    if (file == null || kind !in setOf("video", "image")) {
      release()
      onMediaError(emptyMap<String, Any>())
      return
    }
    val next = file to requireNotNull(kind)
    if (source != next) {
      release()
      source = next
    }
    showIfVisible()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    showIfVisible()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    if (visibility == View.VISIBLE) showIfVisible() else if (opened) release()
  }

  override fun onDetachedFromWindow() {
    release()
    super.onDetachedFromWindow()
  }

  private fun showIfVisible() {
    val (file, kind) = source ?: return
    if (opened || !isAttachedToWindow || windowVisibility != View.VISIBLE) return
    opened = true
    if (kind == "video") showVideo(file) else showImage(file)
  }

  fun release() {
    generation++
    decoding?.cancel(true)
    decoding = null
    animation?.stop()
    animation = null
    main.removeCallbacksAndMessages(null)
    video?.release()
    video = null
    removeAllViews()
    opened = false
    source = null
  }

  private fun fail() {
    release()
    onMediaError(emptyMap<String, Any>())
  }

  private fun showImage(file: File) {
    val bar = LinearLayout(context).apply {
      gravity = Gravity.CENTER
      setBackgroundColor(mediaBarColor)
    }
    val less = mediaButton(context, "−").apply { contentDescription = "缩小图片" }
    val reset = mediaButton(context, "复位 · 100%")
    val more = mediaButton(context, "+").apply { contentDescription = "放大图片" }
    fun zoomChanged(zoom: Float) {
      val percent = (100 * zoom).roundToInt()
      less.isEnabled = zoom > 1f
      more.isEnabled = zoom < ImageViewport.MAX_ZOOM
      val label = "复位 · $percent%"
      if (reset.text != label || reset.contentDescription == null) {
        reset.text = label
        reset.contentDescription = "还原图片大小，当前 $percent%"
      }
    }
    val target = ZoomableAttachmentImage(context, ::zoomChanged)
    less.setOnClickListener { target.zoomBy(0.5f) }
    reset.setOnClickListener { target.zoomTo(1f) }
    more.setOnClickListener { target.zoomBy(2f) }
    less.isEnabled = false
    reset.isEnabled = false
    more.isEnabled = false
    bar.addView(less)
    bar.addView(reset)
    bar.addView(more)
    addView(target, LayoutParams(-1, 0, 1f))
    addView(bar, LayoutParams(-1, LayoutParams.WRAP_CONTENT))
    val ticket = generation
    decoding = decoder.submit {
      val drawable = runCatching { decodeMediaImage(file, resources) }.getOrNull()
      main.post {
        if (ticket != generation) return@post
        if (drawable == null) {
          fail()
        } else {
          if (drawable is Animatable && Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            target.setLayerType(View.LAYER_TYPE_SOFTWARE, null)
          }
          target.display(drawable)
          reset.isEnabled = true
          zoomChanged(1f)
          animation = drawable as? Animatable
          animation?.start()
        }
      }
    }
  }

  private fun showVideo(file: File) {
    if (!isVideoContainer(file)) {
      fail()
      return
    }
    val player = AttachmentVideoPlayer(context, file, ::fail)
    video = player
    addView(player, LayoutParams(-1, -1))
  }

  companion object {
    private val decoder = Executors.newSingleThreadExecutor()
  }
}
