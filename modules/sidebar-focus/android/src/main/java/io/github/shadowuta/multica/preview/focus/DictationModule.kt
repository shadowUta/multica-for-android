package io.github.shadowuta.multica.preview.focus

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.speech.RecognizerIntent
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private class DictationContract : AppContextActivityResultContract<String, String?> {
  override fun createIntent(context: Context, input: String) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
    putExtra(RecognizerIntent.EXTRA_PROMPT, input)
  }
  override fun parseResult(input: String, resultCode: Int, intent: Intent?): String? =
    if (resultCode == Activity.RESULT_OK) intent?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
    else null
}

class DictationModule : Module() {
  private lateinit var launcher: AppContextActivityResultLauncher<String, String?>
  private val listening = AtomicBoolean(false)
  override fun definition() = ModuleDefinition {
    Name("MulticaDictation")
    RegisterActivityContracts { launcher = registerForActivityResult(DictationContract()) }
    AsyncFunction("listen") Coroutine { prompt: String ->
      check(listening.compareAndSet(false, true))
      try {
        withContext(Dispatchers.Main.immediate) { launcher.launch(prompt) }
      } finally {
        listening.set(false)
      }
    }
  }
}
