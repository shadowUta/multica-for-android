package io.github.shadowuta.multica.preview.focus

import android.app.ActivityManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.FileDescriptor
import java.io.PrintWriter
import java.util.concurrent.TimeUnit

class WorkspaceNoticeService : Service() {
  companion object {
    internal const val ALERT = 94812
    internal const val OPEN = "multica.open.workspace.inbox"
    private const val ONGOING = 94811
    private const val STATUS_CHANNEL = "workspace_connection"
    private const val INBOX_CHANNEL = "workspace_inbox"
    private const val STOP = "multica.stop.workspace.inbox"
  }
  private val main = Handler(Looper.getMainLooper())
  private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
    .retryOnConnectionFailure(false).pingInterval(25, TimeUnit.SECONDS).build()
  private val manager get() = getSystemService(NotificationManager::class.java)
  private var binding: NoticeBinding? = null
  private var socket: WebSocket? = null
  private var read: Call? = null
  private var queued = false
  private var known: Set<String>? = null
  private var failures = 0
  private var receivedHints = 0
  private var startedReads = 0
  private var verifiedReads = 0
  private var alerts = 0
  private val syncWake by lazy {
    getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Multica:InboxSync").apply {
      setReferenceCounted(false)
    }
  }
  override fun dump(fd: FileDescriptor, writer: PrintWriter, args: Array<out String>) {
    writer.println("Inbox connection: hints=$receivedHints reads=$startedReads verified=$verifiedReads alerts=$alerts pending=${read != null}")
  }
  private val catchUp = object : Runnable {
    override fun run() {
      val scope = binding ?: return
      if (!current(scope)) return
      refresh(scope)
      main.postDelayed(this, 60_000)
    }
  }
  private val heartbeat = object : Runnable {
    override fun run() {
      if (socket?.send("""{"type":"ping"}""") == true) main.postDelayed(this, 25_000)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val next = WorkspaceNoticeState.current
    if (next != null && intent?.action == STOP && next.key == intent.getStringExtra(OPEN)) {
      WorkspaceNoticeState.setChoice(this, next.key, false)
      WorkspaceNoticeState.release(this, next.key)
      return START_NOT_STICKY
    }
    if (next == null || !manager.areNotificationsEnabled()) { stopSelf(startId); return START_NOT_STICKY }
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(NotificationChannel(STATUS_CHANNEL, "后台通知连接", NotificationManager.IMPORTANCE_LOW))
      manager.createNotificationChannel(NotificationChannel(INBOX_CHANNEL, "工作区收件箱", NotificationManager.IMPORTANCE_DEFAULT))
    }
    startForeground(ONGOING, notification(next, false))
    if (binding !== next) {
      detach()
      manager.cancel(ALERT)
      binding = next
      known = null; failures = 0
      main.post(catchUp)
      connect(next)
    }
    return START_NOT_STICKY
  }

  @Suppress("DEPRECATION")
  private fun notification(scope: NoticeBinding, alert: Boolean): Notification {
    val channel = if (alert) INBOX_CHANNEL else STATUS_CHANNEL
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, channel) else Notification.Builder(this)
    builder.setSmallIcon(android.R.drawable.ic_dialog_info)
      .setContentTitle(if (alert) "Multica · 收件箱" else "Multica · 正在接收通知")
      .setContentText(if (alert) "你有新的工作区通知。" else "后台连接已开启。")
      .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(!alert).setAutoCancel(alert).setOngoing(!alert)
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    if (launch != null) {
      launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      launch.putExtra(OPEN, scope.key)
      builder.setContentIntent(PendingIntent.getActivity(this, ALERT, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    }
    if (!alert) {
      val action = Intent(this, WorkspaceNoticeService::class.java).setAction(STOP).putExtra(OPEN, scope.key)
      builder.addAction(0, "停止接收", PendingIntent.getService(this, ONGOING, action, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    }
    return builder.build()
  }

  private fun current(scope: NoticeBinding) = binding === scope && WorkspaceNoticeState.current === scope
  private fun detach() {
    main.removeCallbacksAndMessages(null)
    socket?.cancel(); socket = null
    read?.cancel(); read = null
    if (syncWake.isHeld) syncWake.release()
    queued = false
  }

  private fun connect(scope: NoticeBinding) {
    if (!current(scope)) return
    val url = scope.origin.newBuilder().addPathSegment("ws").addQueryParameter("workspace_slug", scope.slug)
      .addQueryParameter("client_platform", "mobile").addQueryParameter("client_os", "android")
      .addQueryParameter("client_version", scope.version).build()
    var authenticated = false
    val next = client.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
      override fun onOpen(ws: WebSocket, response: Response) { main.post {
        if (current(scope) && socket === ws) ws.send(JSONObject().put("type", "auth")
          .put("payload", JSONObject().put("token", scope.token)).toString()) else ws.cancel()
      } }
      override fun onMessage(ws: WebSocket, text: String) { main.post {
        if (!current(scope) || socket !== ws || text.length > 256 * 1024) return@post
        val type = runCatching { JSONObject(text).optString("type") }.getOrNull() ?: return@post
        if (type == "auth_ack" && !authenticated) {
          authenticated = true; failures = 0
          main.removeCallbacks(heartbeat); main.postDelayed(heartbeat, 25_000)
          refresh(scope)
        } else if (authenticated && type.startsWith("inbox:")) {
          receivedHints++
          refresh(scope)
        }
      } }
      override fun onClosed(ws: WebSocket, code: Int, reason: String) { main.post {
        if (code == 1008 && current(scope) && socket === ws) WorkspaceNoticeState.release(this@WorkspaceNoticeService, scope.key)
        else lost(scope, ws)
      } }
      override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) { main.post {
        if (current(scope) && socket === ws && response?.code in listOf(401, 403)) WorkspaceNoticeState.release(this@WorkspaceNoticeService, scope.key)
        else lost(scope, ws)
      } }
    })
    socket = next
    main.postDelayed({ if (current(scope) && socket === next && !authenticated) lost(scope, next) }, 15_000)
  }

  private fun lost(scope: NoticeBinding, ws: WebSocket) {
    if (!current(scope) || ws !== socket) return
    socket = null; ws.cancel()
    main.removeCallbacks(heartbeat)
    // A fresh authoritative list also covers notifications arriving during an outage.
    refresh(scope)
    val delay = minOf(60_000L, 1000L shl minOf(failures++, 6))
    main.postDelayed({ connect(scope) }, delay)
  }

  private fun refresh(scope: NoticeBinding) {
    if (!current(scope)) return
    if (!manager.areNotificationsEnabled()) { WorkspaceNoticeState.release(this, scope.key); return }
    if (read != null) { queued = true; return }
    // Allow an already delivered hint to finish its scoped read when the display turns off.
    // The bounded lock is released on every completion, cancellation, and service stop.
    syncWake.acquire(18_000L)
    val request = Request.Builder().url(scope.origin.newBuilder().addPathSegments("api/inbox").build())
      .header("Authorization", "Bearer " + scope.token).header("X-Workspace-Slug", scope.slug)
      .header("X-Client-Platform", "mobile").header("X-Client-OS", "android").header("X-Client-Version", scope.version).build()
    val requestCall = client.newCall(request)
    requestCall.timeout().timeout(15, TimeUnit.SECONDS)
    read = requestCall
    startedReads++
    requestCall.enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) { main.post { finish(scope, requestCall, null, false) } }
      override fun onResponse(call: Call, response: Response) {
        response.use {
          val denied = it.code == 401 || it.code == 403 || it.code == 404
          val ids = if (it.isSuccessful) runCatching {
            val body = requireNotNull(it.body)
            val source = body.source()
            val limit = 4L * 1024 * 1024
            require(!source.request(limit + 1))
            val rows = JSONArray(source.readUtf8())
            require(rows.length() <= 2000)
            buildSet {
              for (index in 0 until rows.length()) {
                val row = rows.getJSONObject(index)
                require(row.getString("workspace_id") == scope.workspace && row.getString("recipient_type") == "member" &&
                  row.getString("recipient_id") == scope.user && !row.getBoolean("archived"))
                if (!row.getBoolean("read")) add(row.getString("id"))
              }
            }
          }.getOrNull() else null
          main.post { finish(scope, requestCall, ids, denied) }
        }
      }
    })
  }

  private fun finish(scope: NoticeBinding, call: Call, unread: Set<String>?, denied: Boolean) {
    if (!current(scope) || read !== call) return
    read = null
    if (syncWake.isHeld) syncWake.release()
    if (denied) { WorkspaceNoticeState.release(this, scope.key); return }
    if (unread != null) {
      verifiedReads++
      val previous = known
      known = unread
      if (unread.isEmpty()) manager.cancel(ALERT)
      if (previous != null && unread.any { it !in previous } && manager.areNotificationsEnabled()) {
        val importance = ActivityManager.RunningAppProcessInfo().also { ActivityManager.getMyMemoryState(it) }.importance
        if (importance != ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND || getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
          manager.notify(ALERT, notification(scope, true))
          alerts++
        }
      }
    }
    if (queued) { queued = false; refresh(scope) }
  }

  override fun onDestroy() {
    val old = binding
    binding = null
    detach()
    if (WorkspaceNoticeState.current === old) WorkspaceNoticeState.current = null
    manager.cancel(ALERT)
    // Closing an idle TLS connection can write close_notify to its socket.
    val worker = client.dispatcher.executorService
    worker.execute { client.connectionPool.evictAll() }
    worker.shutdown()
    super.onDestroy()
  }
}
