package io.github.shadowuta.multica.preview.focus

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject

internal class NoticeBinding(val key: String, val origin: HttpUrl, val workspace: String, val slug: String,
                             val user: String, val token: String, val version: String)

internal object WorkspaceNoticeState {
  @Volatile var current: NoticeBinding? = null
  private fun prefs(context: Context) = context.getSharedPreferences("workspace_notification_choices", Context.MODE_PRIVATE)
  fun enabled(context: Context, key: String) = prefs(context).getBoolean(key, false)
  fun setChoice(context: Context, key: String, value: Boolean) {
    prefs(context).edit().also { if (value) it.putBoolean(key, true) else it.remove(key) }.apply()
  }
  @Synchronized fun start(context: Context, next: NoticeBinding) {
    if (!enabled(context, next.key)) return
    val intent = Intent(context, WorkspaceNoticeService::class.java)
    if (current?.let { it.key == next.key && it.token == next.token } == true) return
    current = next
    try { if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent) }
    catch (error: RuntimeException) { if (current === next) current = null; throw error }
  }
  @Synchronized fun release(context: Context, key: String) {
    if (current?.key != key) return
    current = null
    context.stopService(Intent(context, WorkspaceNoticeService::class.java))
    context.getSystemService(NotificationManager::class.java).cancel(WorkspaceNoticeService.ALERT)
  }
}

class WorkspaceNoticeModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext).applicationContext
  private var mine: String? = null
  private var opened: String? = null

  override fun definition() = ModuleDefinition {
    Name("MulticaWorkspaceNotices")
    Events("onInboxOpen")
    Function("enabled") { key: String -> WorkspaceNoticeState.enabled(context, key) }
    Function("bind") { key: String, address: String, workspace: String, slug: String, user: String, frame: String, version: String, enable: Boolean ->
      val url = address.toHttpUrl()
      require(url.isHttps && url.username.isEmpty() && url.password.isEmpty() && url.encodedPath == "/" && url.query == null && url.fragment == null)
      require(Regex("[a-zA-Z0-9_-]+").matches(slug) && key.isNotBlank() && workspace.isNotBlank() && user.isNotBlank())
      val auth = JSONObject(frame)
      require(auth.getString("type") == "auth")
      val token = auth.getJSONObject("payload").getString("token")
      require(token.isNotBlank())
      val available = context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
      if (enable && available) WorkspaceNoticeState.setChoice(context, key, true)
      if (available && WorkspaceNoticeState.enabled(context, key)) {
        mine = key
        WorkspaceNoticeState.start(context, NoticeBinding(key, url, workspace, slug, user, token, version))
      }
      available && WorkspaceNoticeState.enabled(context, key)
    }
    Function("disable") { key: String ->
      WorkspaceNoticeState.setChoice(context, key, false)
      WorkspaceNoticeState.release(context, key)
    }
    Function("release") { key: String ->
      if (mine == key) mine = null
      WorkspaceNoticeState.release(context, key)
    }
    OnNewIntent { intent ->
      intent.getStringExtra(WorkspaceNoticeService.OPEN)?.let { key ->
        opened = key
        intent.removeExtra(WorkspaceNoticeService.OPEN)
        sendEvent("onInboxOpen")
      }
    }
    Function("consumeOpen") { key: String ->
      val intent = appContext.currentActivity?.intent
      val target = opened ?: intent?.getStringExtra(WorkspaceNoticeService.OPEN)
      if (target == key) {
        opened = null
        intent?.removeExtra(WorkspaceNoticeService.OPEN)
        true
      } else false
    }
    OnDestroy { mine?.let { WorkspaceNoticeState.release(context, it) }; mine = null }
  }
}
