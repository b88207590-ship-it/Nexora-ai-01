package ai.nexora.sky

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.Base64
import android.util.DisplayMetrics
import android.view.WindowManager
import java.io.ByteArrayOutputStream

/**
 * Foreground MediaProjection screen-sharing service for NEXORA AI native Android builds.
 *
 * Requires explicit runtime user consent obtained via
 * `MediaProjectionManager.createScreenCaptureIntent()` inside the host Activity.
 * Pass `EXTRA_RESULT_CODE` and `EXTRA_RESULT_DATA` when starting this foreground service.
 * Frames remain strictly volatile in memory (JPEG <= 720px wide, ~1 fps) and are never saved to disk.
 */
class NexoraScreenCaptureService : Service() {

    companion object {
        const val ACTION_START = "ai.nexora.sky.action.START_SCREEN_CAPTURE"
        const val ACTION_STOP = "ai.nexora.sky.action.STOP_SCREEN_CAPTURE"
        const val EXTRA_RESULT_CODE = "extra_result_code"
        const val EXTRA_RESULT_DATA = "extra_result_data"

        private const val CHANNEL_ID = "nexora_screen_capture"
        private const val NOTIFICATION_ID = 4202
        private const val MAX_FRAME_WIDTH = 720
        private const val MIN_FRAME_INTERVAL_MS = 900L

        @Volatile
        var onFrameCaptured: ((base64Jpeg: String) -> Unit)? = null

        @Volatile
        var onStateChanged: ((state: String, message: String?) -> Unit)? = null

        @Volatile
        var isCapturing: Boolean = false
            private set
    }

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var handlerThread: HandlerThread? = null
    private var handler: Handler? = null
    private var lastFrameSentAtMs: Long = 0L

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            stopCapture("stopped", "Screen sharing ended.")
            stopSelf()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopCapture("stopped", null)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_START -> {
                val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
                val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(EXTRA_RESULT_DATA)
                }

                if (resultCode != Activity.RESULT_OK || resultData == null) {
                    onStateChanged?.invoke("denied", "Screen capture permission was not granted.")
                    stopSelf()
                    return START_NOT_STICKY
                }

                promoteToForeground()
                startProjection(resultCode, resultData)
            }
        }
        return START_NOT_STICKY
    }

    private fun promoteToForeground() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "NEXORA Live Screen Share",
                NotificationManager.IMPORTANCE_LOW
            )
            channel.description = "Active while sharing your screen with NEXORA AI."
            manager.createNotificationChannel(channel)
        }

        val notificationBuilder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        val notification = notificationBuilder
            .setContentTitle("NEXORA AI Screen Sharing")
            .setContentText("Live screen vision is active. Tap End in NEXORA to stop.")
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun startProjection(resultCode: Int, resultData: Intent) {
        stopCapture(null, null)

        val projectionManager =
            getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val projection = projectionManager.getMediaProjection(resultCode, resultData)
        if (projection == null) {
            onStateChanged?.invoke("error", "Unable to acquire Android MediaProjection.")
            stopSelf()
            return
        }

        val metrics = DisplayMetrics()
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(metrics)

        val scale = (MAX_FRAME_WIDTH.toFloat() / metrics.widthPixels.coerceAtLeast(1)).coerceAtMost(1f)
        val width = (metrics.widthPixels * scale).toInt().coerceAtLeast(2)
        val height = (metrics.heightPixels * scale).toInt().coerceAtLeast(2)
        val density = metrics.densityDpi

        val thread = HandlerThread("NexoraScreenCapture").also { it.start() }
        val captureHandler = Handler(thread.looper)

        handlerThread = thread
        handler = captureHandler
        mediaProjection = projection
        projection.registerCallback(projectionCallback, captureHandler)

        val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        imageReader = reader
        reader.setOnImageAvailableListener({ r ->
            val image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
            try {
                val now = System.currentTimeMillis()
                if (now - lastFrameSentAtMs < MIN_FRAME_INTERVAL_MS) return@setOnImageAvailableListener
                val callback = onFrameCaptured ?: return@setOnImageAvailableListener

                val plane = image.planes[0]
                val buffer = plane.buffer
                val pixelStride = plane.pixelStride
                val rowStride = plane.rowStride
                val rowPadding = rowStride - pixelStride * image.width

                val paddedWidth = image.width + rowPadding / pixelStride
                val rawBitmap = Bitmap.createBitmap(paddedWidth, image.height, Bitmap.Config.ARGB_8888)
                rawBitmap.copyPixelsFromBuffer(buffer)
                val cropped = if (paddedWidth != image.width) {
                    Bitmap.createBitmap(rawBitmap, 0, 0, image.width, image.height)
                } else {
                    rawBitmap
                }

                val out = ByteArrayOutputStream()
                cropped.compress(Bitmap.CompressFormat.JPEG, 65, out)
                val base64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)

                if (cropped !== rawBitmap) rawBitmap.recycle()
                cropped.recycle()

                lastFrameSentAtMs = now
                callback.invoke(base64)
            } catch (_: Throwable) {
                // Skip transient frame errors cleanly
            } finally {
                image.close()
            }
        }, captureHandler)

        virtualDisplay = projection.createVirtualDisplay(
            "NexoraLiveScreen",
            width,
            height,
            density,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            captureHandler
        )

        isCapturing = true
        onStateChanged?.invoke("active", null)
    }

    private fun stopCapture(notifyState: String?, message: String?) {
        isCapturing = false
        try {
            virtualDisplay?.release()
        } catch (_: Throwable) {}
        virtualDisplay = null

        try {
            imageReader?.setOnImageAvailableListener(null, null)
            imageReader?.close()
        } catch (_: Throwable) {}
        imageReader = null

        try {
            mediaProjection?.unregisterCallback(projectionCallback)
            mediaProjection?.stop()
        } catch (_: Throwable) {}
        mediaProjection = null

        try {
            handlerThread?.quitSafely()
        } catch (_: Throwable) {}
        handlerThread = null
        handler = null

        if (notifyState != null) {
            onStateChanged?.invoke(notifyState, message)
        }
    }

    override fun onDestroy() {
        stopCapture("stopped", null)
        super.onDestroy()
    }
}
