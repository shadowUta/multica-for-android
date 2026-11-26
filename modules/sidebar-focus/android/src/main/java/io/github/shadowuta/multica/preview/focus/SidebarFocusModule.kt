package io.github.shadowuta.multica.preview.focus

import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SidebarFocusModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MulticaSidebarFocus")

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
  }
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
