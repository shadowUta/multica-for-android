package io.github.shadowuta.multica.preview.focus

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.net.SocketTimeoutException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class BrowserLoginModule : Module() {
  private var active: Pair<String, BrowserLoginReceiver>? = null
  private var cancelled: String? = null
  private val lock = Any()

  override fun definition() = ModuleDefinition {
    Name("MulticaBrowserLogin")

    Function("cancel") { id: String ->
      synchronized(lock) {
        cancelled = id
        active?.takeIf { it.first == id }?.second?.close()
      }
    }
    AsyncFunction("login") Coroutine { origin: String, id: String ->
      withContext(Dispatchers.IO) { login(origin, id) }
    }
    OnDestroy {
      synchronized(lock) {
        active?.second?.close()
        active = null
      }
    }
  }

  private suspend fun login(origin: String, id: String): Map<String, String> {
    val receiver = synchronized(lock) {
      if (id == cancelled || active != null) return mapOf("status" to "cancelled")
      try {
        BrowserLoginReceiver(5 * 60_000L).also { active = id to it }
      } catch (_: IOException) {
        return mapOf("status" to "unavailable")
      }
    }
    return try {
      val url = receiver.loginUrl(origin)
      withContext(Dispatchers.Main.immediate) {
        synchronized(lock) {
          if (id == cancelled || active?.second !== receiver) throw IOException()
          val activity = appContext.currentActivity ?: throw ActivityNotFoundException()
          activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
        }
      }
      mapOf("status" to "ok", "token" to receiver.receive())
    } catch (_: SocketTimeoutException) {
      mapOf("status" to "expired")
    } catch (_: IOException) {
      mapOf("status" to "cancelled")
    } catch (_: IllegalArgumentException) {
      mapOf("status" to "unavailable")
    } catch (_: ActivityNotFoundException) {
      mapOf("status" to "unavailable")
    } catch (_: SecurityException) {
      mapOf("status" to "unavailable")
    } finally {
      receiver.close()
      synchronized(lock) { if (active?.second === receiver) active = null }
    }
  }
}
