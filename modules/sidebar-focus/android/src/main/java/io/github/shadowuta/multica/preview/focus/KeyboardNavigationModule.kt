package io.github.shadowuta.multica.preview.focus

import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.Window
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KeyboardNavigationModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var observing = false
  private var activeWindow: Window? = null
  private var previous: Window.Callback? = null
  private var installed: Window.Callback? = null

  private fun install() {
    val window = appContext.currentActivity?.window ?: return
    if (!observing || activeWindow === window) return
    detach()
    val original = window.callback ?: return
    val wrapper = object : Window.Callback by original {
      override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val chord = when {
          event.hasModifiers(KeyEvent.META_CTRL_ON) && event.keyCode == KeyEvent.KEYCODE_K -> "search"
          event.hasModifiers(KeyEvent.META_ALT_ON) && event.keyCode in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 ->
            (event.keyCode - KeyEvent.KEYCODE_0).toString()
          else -> null
        }
        if (chord == null || !observing) return original.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) sendEvent("onWorkspaceShortcut", mapOf("key" to chord))
        return true
      }
    }
    previous = original
    installed = wrapper
    activeWindow = window
    window.callback = wrapper
  }
  private fun detach() {
    val window = activeWindow
    if (window != null && window.callback === installed) window.callback = previous
    activeWindow = null
    previous = null
    installed = null
  }
  override fun definition() = ModuleDefinition {
    Name("MulticaKeyboardNavigation")
    Events("onWorkspaceShortcut")
    OnStartObserving("onWorkspaceShortcut") { observing = true; main.post { install() } }
    OnStopObserving("onWorkspaceShortcut") { observing = false; main.post { if (!observing) detach() } }
    OnActivityEntersForeground { main.post { install() } }
    OnDestroy { observing = false; main.post { detach() } }
  }
}
