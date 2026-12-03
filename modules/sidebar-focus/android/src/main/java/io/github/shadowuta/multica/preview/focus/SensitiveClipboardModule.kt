package io.github.shadowuta.multica.preview.focus

import android.content.ClipData
import android.content.ClipboardManager
import android.os.PersistableBundle
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SensitiveClipboardModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MulticaSensitiveClipboard")
    AsyncFunction("copy") { value: String ->
      val context = requireNotNull(appContext.reactContext)
      val clipboard = requireNotNull(context.getSystemService(ClipboardManager::class.java))
      val clip = ClipData.newPlainText("API Token", value)
      clip.description.extras = PersistableBundle().apply {
        putBoolean("android.content.extra.IS_SENSITIVE", true)
      }
      clipboard.setPrimaryClip(clip)
    }
  }
}
