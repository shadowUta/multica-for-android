package io.github.shadowuta.multica.preview.focus

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.widget.Button
import kotlin.math.roundToInt

internal val mediaBarColor = Color.rgb(28, 30, 34)
internal fun Context.dp(value: Int) = (resources.displayMetrics.density * value).roundToInt()

internal fun mediaButton(context: Context, label: String) =
  Button(context, null, android.R.attr.borderlessButtonStyle).apply {
    text = label
    isAllCaps = false
    textSize = 15f
    minWidth = context.dp(48)
    minimumWidth = minWidth
    minHeight = context.dp(48)
    setPadding(context.dp(8), 0, context.dp(8), 0)
    setTextColor(ColorStateList(
      arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
      intArrayOf(Color.LTGRAY, Color.WHITE),
    ))
  }
