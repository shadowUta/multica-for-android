package io.github.shadowuta.multica.preview.focus

import android.graphics.Rect
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SidebarFocusModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MulticaSidebarFocus")

    AsyncFunction("setDrawerGestureArea") { tag: Int, enabled: Boolean ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@AsyncFunction
      val view = appContext.currentActivity?.findViewById<View>(tag) ?: return@AsyncFunction
      val density = view.resources.displayMetrics.density
      // Keep system Back available above and below the drawer's left-edge gesture area.
      val height = (144 * density).toInt().coerceAtMost(view.height)
      val top = (view.height - height) / 2
      view.systemGestureExclusionRects = if (enabled && height > 0) {
        listOf(Rect(0, top, (36 * density).toInt().coerceAtMost(view.width), top + height))
      } else emptyList()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("handOff") { sidebarTag: Int, menuTag: Int ->
      val activity = appContext.currentActivity ?: return@AsyncFunction
      val sidebar = activity.findViewById<View>(sidebarTag) ?: return@AsyncFunction
      val menu = activity.findViewById<View>(menuTag) ?: return@AsyncFunction
      if (!sidebar.isAttachedToWindow || sidebar.rootView !== menu.rootView) return@AsyncFunction

      // Keyboard and accessibility focus can be on different views.
      val moveKeyboardFocus = sidebar.hasFocus()
      val moveAccessibilityFocus = sidebar.hasAccessibilityFocus()
      if (moveKeyboardFocus) menu.requestFocus()
      if (moveAccessibilityFocus) {
        menu.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("restoreAccessibilityFocus") { tag: Int ->
      val activity = appContext.currentActivity ?: return@AsyncFunction
      val manager = activity.getSystemService(AccessibilityManager::class.java)
      if (manager?.isTouchExplorationEnabled != true) return@AsyncFunction
      val target = activity.findViewById<View>(tag) ?: return@AsyncFunction
      target.focusWhenWindowIsActive()
    }.runOnQueue(Queues.MAIN)
  }
}

private fun View.focusWhenWindowIsActive() {
  if (!isAttachedToWindow) return

  fun focus() = postOnAnimation {
    if (isAttachedToWindow && hasWindowFocus() && isShown) {
      performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
    }
  }

  if (hasWindowFocus()) {
    focus()
    return
  }

  val observer = viewTreeObserver
  val listener = object : ViewTreeObserver.OnWindowFocusChangeListener {
    override fun onWindowFocusChanged(hasFocus: Boolean) {
      if (!hasFocus) return
      observer.removeOnWindowFocusChangeListener(this)
      focus()
    }
  }
  observer.addOnWindowFocusChangeListener(listener)
  // Remove the listener even if the window is replaced before it gains focus.
  handler?.postDelayed({
    if (observer.isAlive) observer.removeOnWindowFocusChangeListener(listener)
  }, 1000)
}

private fun View.hasAccessibilityFocus(): Boolean {
  if (isAccessibilityFocused) return true
  if (this is ViewGroup) {
    for (index in 0 until childCount) {
      if (getChildAt(index).hasAccessibilityFocus()) return true
    }
  }
  return false
}
