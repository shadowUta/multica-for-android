package io.github.shadowuta.multica.preview.focus

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.media.MediaPlayer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import android.widget.VideoView
import java.io.File
import java.util.Locale

internal class AttachmentVideoPlayer(context: Context, file: File, private val onError: () -> Unit) : LinearLayout(context) {
  private val player = VideoView(context)
  private val controls = LinearLayout(context)
  private val actions = LinearLayout(context)
  private val play = mediaButton(context, "播放")
  private val speed = mediaButton(context, "倍速 1×")
  private val position = TextView(context)
  private val seek = SeekBar(context)
  private val main = Handler(Looper.getMainLooper())
  private var media: MediaPlayer? = null
  private var menu: PopupMenu? = null
  private var rate = 1f
  private var dragging = false
  private var playing = true
  private var completed = false
  private var stopped = false
  private var savedPosition = 0
  private var oneRow: Boolean? = null

  private val refresh = object : Runnable {
    override fun run() {
      if (stopped) return
      if (!dragging && player.duration > 0) {
        savedPosition = if (completed) player.duration else player.currentPosition
        showPosition(savedPosition)
        seek.progress = savedPosition
      }
      main.postDelayed(this, 250)
    }
  }

  init {
    orientation = VERTICAL
    val surface = FrameLayout(context)
    surface.addView(player, FrameLayout.LayoutParams(-1, -1, Gravity.CENTER))
    addView(surface, LayoutParams(-1, 0, 1f))

    controls.setBackgroundColor(mediaBarColor)
    controls.gravity = Gravity.CENTER_VERTICAL
    actions.gravity = Gravity.CENTER_VERTICAL
    play.isEnabled = false
    speed.isEnabled = false
    position.setTextColor(Color.WHITE)
    position.textSize = 14f
    position.textDirection = View.TEXT_DIRECTION_LTR
    position.gravity = Gravity.CENTER
    seek.contentDescription = "视频进度"
    seek.isEnabled = false
    seek.progressTintList = ColorStateList.valueOf(Color.WHITE)
    seek.thumbTintList = ColorStateList.valueOf(Color.WHITE)
    seek.progressBackgroundTintList = ColorStateList.valueOf(Color.GRAY)
    addView(controls, LayoutParams(-1, LayoutParams.WRAP_CONTENT))
    layoutControls(false)

    play.setOnClickListener {
      if (playing && !completed) {
        player.pause()
        playing = false
      } else {
        if (completed) player.seekTo(0)
        completed = false
        playing = true
        player.start()
        applyRate()
      }
      updatePlayButton()
    }
    speed.setOnClickListener { chooseSpeed() }
    seek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
      override fun onStartTrackingTouch(bar: SeekBar) { dragging = true }
      override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) {
        if (fromUser) {
          completed = false
          savedPosition = progress
          player.seekTo(progress)
          showPosition(progress)
        }
      }
      override fun onStopTrackingTouch(bar: SeekBar) { dragging = false }
    })
    player.setOnPreparedListener { prepared ->
      if (stopped) return@setOnPreparedListener
      if (prepared.videoWidth <= 0 || prepared.videoHeight <= 0) {
        onError()
        return@setOnPreparedListener
      }
      media = prepared
      play.isEnabled = true
      speed.isEnabled = true
      seek.max = prepared.duration.coerceAtLeast(1)
      seek.isEnabled = prepared.duration > 0
      if (savedPosition > 0) player.seekTo(savedPosition)
      if (playing) {
        player.start()
        applyRate()
      }
      updatePlayButton()
      main.removeCallbacks(refresh)
      main.post(refresh)
    }
    player.setOnCompletionListener {
      if (!stopped) {
        completed = true
        playing = false
        updatePlayButton()
        showPosition(player.duration)
      }
    }
    player.setOnErrorListener { _, _, _ ->
      if (!stopped) onError()
      true
    }
    player.setVideoURI(Uri.fromFile(file))
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    val wide = w >= context.dp(460) * resources.configuration.fontScale.coerceAtLeast(1f)
    layoutControls(wide)
  }

  private fun layoutControls(wide: Boolean) {
    if (oneRow == wide) return
    oneRow = wide
    controls.removeAllViews()
    actions.removeAllViews()
    controls.orientation = if (wide) HORIZONTAL else VERTICAL
    if (wide) {
      controls.addView(play)
      controls.addView(seek, LayoutParams(0, context.dp(48), 1f))
      controls.addView(position)
      controls.addView(speed)
    } else {
      controls.addView(seek, LayoutParams(-1, context.dp(40)))
      actions.addView(play)
      actions.addView(position, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      actions.addView(speed)
      controls.addView(actions, LayoutParams(-1, LayoutParams.WRAP_CONTENT))
    }
  }

  private fun showPosition(at: Int) {
    val label = "${clock(at)} / ${clock(player.duration)}"
    if (position.text != label) position.text = label
  }

  private fun updatePlayButton() {
    play.text = if (playing) "暂停" else "播放"
  }

  private fun chooseSpeed() {
    menu?.dismiss()
    menu = PopupMenu(context, speed).also { popup ->
      val choices = listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f)
      choices.forEachIndexed { index, value ->
        popup.menu.add(0, index, index, rateLabel(value)).apply { isChecked = value == rate }
      }
      popup.menu.setGroupCheckable(0, true, true)
      popup.setOnMenuItemClickListener { item ->
        rate = choices[item.itemId]
        // setPlaybackParams starts a paused MediaPlayer, so defer applying its new rate until Play.
        if (playing) applyRate()
        speed.text = "倍速 " + rateLabel(rate)
        true
      }
      popup.setOnDismissListener { menu = null }
      popup.show()
    }
  }

  private fun applyRate() {
    val decoder = media ?: return
    try {
      decoder.playbackParams = decoder.playbackParams.setSpeed(rate)
    } catch (_: IllegalArgumentException) {
      rate = decoder.playbackParams.speed
      speed.text = "倍速 " + rateLabel(rate)
      Toast.makeText(context, "当前设备不支持所选倍速。", Toast.LENGTH_SHORT).show()
    } catch (_: IllegalStateException) {
      // A surface change can retire this decoder. Its replacement reapplies the selected speed.
    }
  }

  fun release() {
    stopped = true
    menu?.dismiss()
    main.removeCallbacks(refresh)
    media = null
    player.stopPlayback()
  }

  companion object {
    private fun rateLabel(value: Float) = value.toString().removeSuffix(".0") + "×"
    private fun clock(ms: Int): String {
      val seconds = ms.coerceAtLeast(0) / 1000
      return String.format(Locale.ROOT, "%d:%02d", seconds / 60, seconds % 60)
    }
  }
}
