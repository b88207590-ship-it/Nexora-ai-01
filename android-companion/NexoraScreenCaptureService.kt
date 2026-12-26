package ai.nexora.sky

import android.app.Service
import android.content.Intent
import android.os.IBinder

/**
 * Placeholder foreground MediaProjection service for optional live Android screen preview.
 * Requires explicit runtime user consent via MediaProjectionManager.createScreenCaptureIntent()
 * in the host Activity before streaming JPEG frames to NexoraSkyBridgeClient.
 */
class NexoraScreenCaptureService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Screen frames must remain volatile in memory only (never saved to disk by default).
        return START_NOT_STICKY
    }
}
