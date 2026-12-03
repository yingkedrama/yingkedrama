package uts.sdk.modules.yingkeUpdate

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

class UpdateDownloadService : Service() {
    private var started = false
    private var finished = false
    private var activeStartId = 0
    private var wakeLock: PowerManager.WakeLock? = null
    private val channel = "hulahoop-app-updates"
    private val notificationId = 30110
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (started && !finished) return START_NOT_STICKY
        started = true
        finished = false
        activeStartId = startId
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
                manager.createNotificationChannel(NotificationChannel(channel, "应用更新", NotificationManager.IMPORTANCE_LOW))
            }
            if (Build.VERSION.SDK_INT >= 29)
                startForeground(notificationId, notification(0), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            else startForeground(notificationId, notification(0))
            val power = getSystemService(POWER_SERVICE) as PowerManager
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:apk-update").apply {
                setReferenceCounted(false)
                acquire(930000L)
            }
            val raw = intent?.getStringExtra("request") ?: error("MISSING_REQUEST")
            Thread { AppUpdates.runDownload(this, raw) }.start()
        } catch (_: Exception) { AppUpdates.startupFailed(); finishDownload() }
        return START_NOT_STICKY
    }
    private fun notification(progress: Int): Notification {
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, channel) else Notification.Builder(this)
        builder.setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle("呼拉圈应用更新")
            .setContentText(if (progress >= 100) "正在校验安装包" else "正在下载更新 $progress%")
            .setProgress(100, progress, false).setOngoing(true).setOnlyAlertOnce(true)
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
            builder.setContentIntent(PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        }
        return builder.build()
    }
    fun showProgress(progress: Int) {
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(notificationId, notification(progress))
    }
    fun finishDownload() {
        finished = true
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE) else stopForeground(true)
        stopSelf(activeStartId)
    }
    override fun onDestroy() {
        if (!finished) AppUpdates.interrupt("UPDATE_INTERRUPTED")
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        super.onDestroy()
    }
}
