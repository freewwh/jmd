package com.jmcomic.desktop

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Foreground service (dataSync) that keeps the process alive while a download
 * task is running and mirrors its progress into an ongoing notification.
 *
 * A partial WakeLock is held for the lifetime of the service so the CPU keeps
 * running when the screen turns off.
 */
class DownloadService : Service() {
  companion object {
    const val CHANNEL_ID = "downloads"
    const val NOTIFICATION_ID = 1001

    private const val ACTION_SYNC = "com.jmcomic.desktop.action.SYNC_DOWNLOAD"
    private const val ACTION_STOP = "com.jmcomic.desktop.action.STOP_DOWNLOAD"

    private const val EXTRA_TITLE = "title"
    private const val EXTRA_MESSAGE = "message"
    private const val EXTRA_PROGRESS = "progress"
    private const val EXTRA_INDETERMINATE = "indeterminate"

    @Volatile
    private var running = false

    /**
     * Starts or updates the foreground service. Passing `active = false` stops
     * the service and removes its notification.
     */
    fun sync(
      context: Context,
      active: Boolean,
      title: String,
      message: String?,
      progress: Double,
      indeterminate: Boolean,
    ) {
      val intent = Intent(context, DownloadService::class.java).apply {
        action = if (active) ACTION_SYNC else ACTION_STOP
        putExtra(EXTRA_TITLE, title)
        putExtra(EXTRA_MESSAGE, message)
        putExtra(EXTRA_PROGRESS, progress)
        putExtra(EXTRA_INDETERMINATE, indeterminate)
      }
      if (!active) {
        context.stopService(intent)
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.cancel(NOTIFICATION_ID)
        return
      }
      if (running) {
        // The service is already in the foreground; a plain start is allowed
        // even when the app is in the background (e.g. queue advancing).
        context.startService(intent)
      } else {
        ContextCompat.startForegroundService(context, intent)
      }
    }

    fun isRunning(): Boolean = running
  }

  private var wakeLock: PowerManager.WakeLock? = null

  override fun onCreate() {
    super.onCreate()
    ensureChannel()
    acquireWakeLock()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopForegroundCompat()
      stopSelf()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "正在下载漫画"
    val message = intent?.getStringExtra(EXTRA_MESSAGE)?.takeIf { it.isNotBlank() }
    val progress = intent?.getDoubleExtra(EXTRA_PROGRESS, -1.0) ?: -1.0
    val indeterminate = intent?.getBooleanExtra(EXTRA_INDETERMINATE, progress < 0.0) ?: (progress < 0.0)

    val notification = buildNotification(title, message, progress, indeterminate)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      running = true
    } catch (error: Exception) {
      running = false
      stopSelf()
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    running = false
    releaseWakeLock()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      getString(R.string.download_channel_name),
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      description = getString(R.string.download_channel_description)
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }

  private fun buildNotification(
    title: String,
    message: String?,
    progress: Double,
    indeterminate: Boolean,
  ): Notification {
    val launchIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val contentIntent = PendingIntent.getActivity(
      this,
      0,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_download)
      .setContentTitle(title)
      .setContentText(message ?: getString(R.string.download_notification_default_message))
      .setContentIntent(contentIntent)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)

    if (indeterminate || progress < 0.0) {
      builder.setProgress(0, 0, true)
    } else {
      val percent = progress.coerceIn(0.0, 100.0).toInt()
      builder.setProgress(100, percent, false)
    }
    return builder.build()
  }

  private fun stopForegroundCompat() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
  }

  private fun acquireWakeLock() {
    if (wakeLock?.isHeld == true) return
    val power = getSystemService(Context.POWER_SERVICE) as PowerManager
    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "JMComicDesk:Download").apply {
      setReferenceCounted(false)
      // Hard upper bound (6h) as a safety net; released explicitly on destroy.
      acquire(6 * 60 * 60 * 1000L)
    }
  }

  private fun releaseWakeLock() {
    wakeLock?.let { lock ->
      if (lock.isHeld) {
        try {
          lock.release()
        } catch (_: RuntimeException) {
        }
      }
    }
    wakeLock = null
  }
}
