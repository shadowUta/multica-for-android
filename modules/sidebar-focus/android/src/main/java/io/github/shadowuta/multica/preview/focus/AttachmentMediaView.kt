package io.github.shadowuta.multica.preview.focus

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.Animatable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import android.widget.VideoView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.File
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.Future

class AttachmentMediaView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onMediaError by EventDispatcher()
  private val main = Handler(Looper.getMainLooper())
  private var generation = 0
  private var decoding: Future<*>? = null
  private var animation: Animatable? = null
  private var video: VideoView? = null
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
    video?.stopPlayback()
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
    val target = ImageView(context).apply {
      scaleType = ImageView.ScaleType.FIT_CENTER
      contentDescription = "图片预览"
    }
    addView(target, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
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
          target.setImageDrawable(drawable)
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
    val player = VideoView(context)
    video = player
    val surface = FrameLayout(context)
    surface.addView(player, FrameLayout.LayoutParams(-1, -1, Gravity.CENTER))
    addView(surface, LayoutParams(-1, 0, 1f))
    val controls = LinearLayout(context).apply {
      gravity = Gravity.CENTER_VERTICAL
      setBackgroundColor(Color.WHITE)
    }
    val toggle = Button(context).apply { text = "播放"; isEnabled = false }
    val position = TextView(context).apply {
      setTextColor(Color.BLACK)
      textDirection = View.TEXT_DIRECTION_LTR
    }
    val seek = SeekBar(context).apply {
      contentDescription = "视频进度"
      isEnabled = false
    }
    controls.addView(toggle)
    controls.addView(seek, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    controls.addView(position)
    addView(controls, LayoutParams(-1, LayoutParams.WRAP_CONTENT))

    var dragging = false
    fun update(at: Int) {
      val label = "${clock(at)} / ${clock(player.duration)}"
      if (position.text != label) position.text = label
      if (!dragging) seek.progress = at
    }
    val refresh = object : Runnable {
      override fun run() {
        if (video !== player) return
        if (!dragging) update(player.currentPosition)
        main.postDelayed(this, 250)
      }
    }
    toggle.setOnClickListener {
      if (player.isPlaying) {
        player.pause()
        toggle.text = "播放"
      } else {
        if (player.currentPosition >= player.duration) player.seekTo(0)
        player.start()
        toggle.text = "暂停"
      }
    }
    seek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
      override fun onStartTrackingTouch(bar: SeekBar) { dragging = true }
      override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) {
        if (fromUser) {
          player.seekTo(progress)
          position.text = "${clock(progress)} / ${clock(player.duration)}"
        }
      }
      override fun onStopTrackingTouch(bar: SeekBar) { dragging = false }
    })
    player.setOnPreparedListener {
      if (video !== player) return@setOnPreparedListener
      if (it.videoWidth <= 0 || it.videoHeight <= 0) {
        fail()
        return@setOnPreparedListener
      }
      toggle.isEnabled = true
      seek.max = player.duration.coerceAtLeast(1)
      seek.isEnabled = player.duration > 0
      player.start()
      toggle.text = "暂停"
      main.post(refresh)
    }
    player.setOnCompletionListener {
      if (video === player) {
        toggle.text = "播放"
        update(player.duration)
      }
    }
    player.setOnErrorListener { _, _, _ ->
      if (video === player) fail()
      true
    }
    player.setVideoURI(Uri.fromFile(file))
  }

  companion object {
    private val decoder = Executors.newSingleThreadExecutor()
    private fun clock(ms: Int): String {
      val seconds = ms.coerceAtLeast(0) / 1000
      return String.format(Locale.ROOT, "%d:%02d", seconds / 60, seconds % 60)
    }
  }
}
