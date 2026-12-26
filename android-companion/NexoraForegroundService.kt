package ai.nexora.sky

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder

/**
 * Persistent foreground service keeping NEXORA SKY connected while SKY is ON.
 * Provides a persistent notification with an immediate SKY OFF stop action.
 */
class NexoraForegroundService : Service() {

    private var bridgeClient: NexoraSkyBridgeClient? = null
    private var voiceListener: NexoraContinuousVoiceListener? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            voiceListener?.stop()
            voiceListener = null
            bridgeClient?.disconnect()
            bridgeClient = null
            stopService(Intent(this, NexoraOverlayCursorService::class.java))
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        ensureChannel()
        startForeground(NOTIFICATION_ID, buildNotification("NEXORA SKY is active"))

        val wsUrl = intent?.getStringExtra(EXTRA_WS_URL).orEmpty()
        val token = intent?.getStringExtra(EXTRA_TOKEN).orEmpty()
        val lang = intent?.getStringExtra(EXTRA_LANGUAGE).orEmpty().ifBlank { "en-IN" }

        if (wsUrl.isNotBlank() && token.isNotBlank()) {
            bridgeClient?.disconnect()
            bridgeClient = NexoraSkyBridgeClient(wsUrl, token) { status ->
                val nm = getSystemService(NotificationManager::class.java)
                nm?.notify(NOTIFICATION_ID, buildNotification(status))
            }.also {
                it.connect()
                NexoraAccessibilityService.instance?.attachBridge(it)
            }
        }

        voiceListener?.stop()
        voiceListener = NexoraContinuousVoiceListener(
            context = this,
            languageTag = lang,
            onCommand = { command, language ->
                bridgeClient?.sendVoiceCommand(command, language)
            },
            onStatus = { status ->
                val nm = getSystemService(NotificationManager::class.java)
                nm?.notify(NOTIFICATION_ID, buildNotification(status))
            },
        ).also { it.start() }

        return START_STICKY
    }

    override fun onDestroy() {
        voiceListener?.stop()
        voiceListener = null
        bridgeClient?.disconnect()
        bridgeClient = null
        super.onDestroy()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                CHANNEL_ID,
                "NEXORA SKY Active Control",
                NotificationManager.IMPORTANCE_LOW,
            )
            getSystemService(NotificationManager::class.java)?.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(text: String): Notification {
        val stopIntent = Intent(this, NexoraForegroundService::class.java).setAction(ACTION_STOP)
        val stopPending = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("NEXORA SKY")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .addAction(
                Notification.Action.Builder(null, "SKY OFF", stopPending).build(),
            )
            .build()
    }

    companion object {
        const val CHANNEL_ID = "nexora_sky_active"
        const val NOTIFICATION_ID = 4201
        const val ACTION_STOP = "ai.nexora.sky.ACTION_STOP"
        const val EXTRA_WS_URL = "ws_url"
        const val EXTRA_TOKEN = "token"
        const val EXTRA_LANGUAGE = "language"
    }
}
