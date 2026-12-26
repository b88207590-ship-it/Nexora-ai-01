package ai.nexora.sky

import android.app.Service
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowManager

/**
 * SYSTEM_ALERT_WINDOW floating Burgundy + Rose Gold AI cursor overlay.
 * Drawn strictly at real gesture coordinates dispatched by NexoraAccessibilityService.
 * Uses FLAG_NOT_TOUCHABLE | FLAG_NOT_FOCUSABLE so user touches always pass straight through.
 */
class NexoraOverlayCursorService : Service() {

    private var wm: WindowManager? = null
    private var cursorView: View? = null
    private var params: WindowManager.LayoutParams? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        if (!Settings.canDrawOverlays(this)) return
        wm = getSystemService(WINDOW_SERVICE) as WindowManager

        val dot = View(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#A64C61"))
                setStroke(4, Color.parseColor("#F1DDE0"))
            }
            visibility = View.GONE
        }

        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        params = WindowManager.LayoutParams(
            42,
            42,
            type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
        }

        cursorView = dot
        wm?.addView(dot, params)
    }

    fun showAt(normX: Float, normY: Float) {
        val view = cursorView ?: return
        val lp = params ?: return
        val dm = resources.displayMetrics
        mainHandler.post {
            lp.x = (normX.coerceIn(0f, 1f) * dm.widthPixels).toInt() - 21
            lp.y = (normY.coerceIn(0f, 1f) * dm.heightPixels).toInt() - 21
            view.visibility = View.VISIBLE
            wm?.updateViewLayout(view, lp)
        }
    }

    fun hide() {
        val view = cursorView ?: return
        mainHandler.post { view.visibility = View.GONE }
    }

    override fun onDestroy() {
        instance = null
        cursorView?.let { wm?.removeView(it) }
        cursorView = null
        super.onDestroy()
    }

    companion object {
        @Volatile
        var instance: NexoraOverlayCursorService? = null
            private set
    }
}
