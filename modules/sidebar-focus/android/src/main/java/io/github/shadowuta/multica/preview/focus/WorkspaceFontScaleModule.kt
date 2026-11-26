package io.github.shadowuta.multica.preview.focus

import android.content.ComponentCallbacks
import android.content.Context
import android.content.res.Configuration
import android.util.TypedValue
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WorkspaceFontScaleModule : Module() {
  private val applicationContext: Context?
    get() = appContext.reactContext?.applicationContext
  private var observedContext: Context? = null

  private val configurationCallbacks = object : ComponentCallbacks {
    override fun onConfigurationChanged(newConfig: Configuration) {
      sendEvent("onFontScaleChanged")
    }

    override fun onLowMemory() = Unit
  }

  override fun definition() = ModuleDefinition {
    Name("MulticaWorkspaceFontScale")
    Events("onFontScaleChanged")

    Function("getFontScale") {
      applicationContext?.resources?.configuration?.fontScale?.toDouble()
    }

    Function("fontSizeInDp") { sizeSp: Double ->
      applicationContext?.resources?.displayMetrics?.let { metrics ->
        val sizePx = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sizeSp.toFloat(), metrics)
        (sizePx / metrics.density).toDouble()
      }
    }

    OnStartObserving("onFontScaleChanged") {
      observedContext = applicationContext?.also { it.registerComponentCallbacks(configurationCallbacks) }
    }
    OnStopObserving("onFontScaleChanged") { stopObserving() }
    OnDestroy { stopObserving() }

    OnActivityEntersForeground {
      if (observedContext != null) sendEvent("onFontScaleChanged")
    }
  }

  private fun stopObserving() {
    observedContext?.unregisterComponentCallbacks(configurationCallbacks)
    observedContext = null
  }
}
