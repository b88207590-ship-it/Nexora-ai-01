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
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView

/**
 * Native Android floating Dynamic Island overlay using SYSTEM_ALERT_WINDOW.
 * Shows a compact obsidian + dark-gold pill at the top center of the screen with
 * 7 states: idle, listening, thinking, executing, speaking, completed, error.
 * Tapping expands a compact control panel with command text, progress bar, Mute, and Stop.
 */
class NexoraDynamicIslandOverlayService : Service() {

    private var windowManager: WindowManager? = null
    private var rootContainer: LinearLayout? = null
    private var statusDot: View? = null
    private var titleView: TextView? = null
    private var detailView: TextView? = null
    private var progressBar: ProgressBar? = null
    private var expandedPanel: LinearLayout? = null
    private var muteButton: Button? = null
    private var isExpanded = false
    private var isMuted = false

    private val handler = Handler(Looper.getMainLooper())
    private val autoCollapseRunnable = Runnable { setExpanded(false) }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        buildOverlay()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        intent?.getStringExtra(EXTRA_STATE)?.let { state ->
            updateState(
                state = state,
                message = intent.getStringExtra(EXTRA_MESSAGE),
                progress = intent.getIntExtra(EXTRA_PROGRESS, -1),
            )
        }
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(autoCollapseRunnable)
        rootContainer?.let { runCatching { windowManager?.removeView(it) } }
        rootContainer = null
        instance = null
        super.onDestroy()
    }

    private fun buildOverlay() {
        val density = resources.displayMetrics.density
        val padH = (14 * density).toInt()
        val padV = (8 * density).toInt()

        val pillBg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 28 * density
            setColor(Color.parseColor("#EB1D1015"))
            setStroke((1.4f * density).toInt(), Color.parseColor("#CCA64C61"))
        }

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = pillBg
            setPadding(padH, padV, padH, padV)
            elevation = 16 * density
        }

        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setOnClickListener { setExpanded(!isExpanded) }
        }

        val dot = View(this).apply {
            val size = (8 * density).toInt()
            layoutParams = LinearLayout.LayoutParams(size, size).apply {
                marginEnd = (8 * density).toInt()
            }
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#A64C61"))
            }
        }
        statusDot = dot

        val title = TextView(this).apply {
            text = "NEXORA SKY"
            textSize = 12f
            setTextColor(Color.parseColor("#F1DDE0"))
        }
        titleView = title

        topRow.addView(dot)
        topRow.addView(title)
        container.addView(topRow)

        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(0, (8 * density).toInt(), 0, 0)
        }

        val detail = TextView(this).apply {
            text = "Say \"Hey NEXORA\" or tap to manage tasks."
            textSize = 11f
            setTextColor(Color.parseColor("#D28B96"))
            maxLines = 2
        }
        detailView = detail

        val progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            this.progress = 0
            visibility = View.GONE
        }
        progressBar = progress

        val actionsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
            setPadding(0, (6 * density).toInt(), 0, 0)
        }

        val muteBtn = Button(this).apply {
            text = "Mute"
            textSize = 10f
            setTextColor(Color.parseColor("#F1DDE0"))
            setBackgroundColor(Color.parseColor("#421B29"))
            setOnClickListener {
                isMuted = !isMuted
                text = if (isMuted) "Unmute" else "Mute"
                sendBroadcast(
                    Intent(ACTION_TOGGLE_MUTE).putExtra(EXTRA_MUTED, isMuted).setPackage(packageName),
                )
            }
        }
        muteButton = muteBtn

        val stopBtn = Button(this).apply {
            text = "Stop"
            textSize = 10f
            setTextColor(Color.parseColor("#F1DDE0"))
            setBackgroundColor(Color.parseColor("#A64C61"))
            setOnClickListener {
                val stopIntent = Intent(this@NexoraDynamicIslandOverlayService, NexoraForegroundService::class.java)
                    .setAction(NexoraForegroundService.ACTION_STOP)
                startService(stopIntent)
            }
        }

        actionsRow.addView(muteBtn)
        actionsRow.addView(stopBtn)
        panel.addView(detail)
        panel.addView(progress)
        panel.addView(actionsRow)
        container.addView(panel)
        expandedPanel = panel

        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = (28 * density).toInt()
        }

        var startRawX = 0f
        var startRawY = 0f
        var startX = 0
        var startY = 0
        var dragged = false

        topRow.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                android.view.MotionEvent.ACTION_DOWN -> {
                    startRawX = event.rawX
                    startRawY = event.rawY
                    startX = params.x
                    startY = params.y
                    dragged = false
                    true
                }
                android.view.MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - startRawX).toInt()
                    val dy = (event.rawY - startRawY).toInt()
                    if (kotlin.math.abs(dx) > 8 || kotlin.math.abs(dy) > 8) dragged = true
                    params.x = startX + dx
                    params.y = (startY + dy).coerceAtLeast(0)
                    runCatching { windowManager?.updateViewLayout(container, params) }
                    true
                }
                android.view.MotionEvent.ACTION_UP -> {
                    if (!dragged) setExpanded(!isExpanded)
                    true
                }
                else -> false
            }
        }

        runCatching {
            windowManager?.addView(container, params)
            rootContainer = container
        }
    }

    private fun setExpanded(expand: Boolean) {
        isExpanded = expand
        expandedPanel?.visibility = if (expand) View.VISIBLE else View.GONE
        handler.removeCallbacks(autoCollapseRunnable)
        if (expand) {
            handler.postDelayed(autoCollapseRunnable, 6500L)
        }
    }

    fun updateState(state: String, message: String? = null, progress: Int = -1) {
        handler.post {
            val label = when (state.lowercase()) {
                "starting" -> "Starting"
                "wake_detected" -> "Hey NEXORA"
                "listening" -> "Listening"
                "thinking" -> "Thinking"
                "executing" -> "Executing"
                "speaking" -> "Speaking"
                "paused" -> "Paused"
                "completed" -> "Completed"
                "error" -> "Attention"
                else -> "NEXORA SKY"
            }
            val dotColor = when (state.lowercase()) {
                "starting" -> "#D28B96"
                "wake_detected" -> "#F1DDE0"
                "listening" -> "#A64C61"
                "thinking" -> "#D28B96"
                "executing" -> "#A64C61"
                "speaking" -> "#F1DDE0"
                "paused" -> "#702B40"
                "completed" -> "#F1DDE0"
                "error" -> "#A64C61"
                else -> "#D28B96"
            }
            titleView?.text = label
            (statusDot?.background as? GradientDrawable)?.setColor(Color.parseColor(dotColor))
            if (!message.isNullOrBlank()) {
                detailView?.text = message
            }
            if (progress >= 0) {
                progressBar?.visibility = View.VISIBLE
                progressBar?.progress = progress.coerceIn(0, 100)
            } else {
                progressBar?.visibility = View.GONE
            }
            if (state.equals("completed", ignoreCase = true) || state.equals("idle", ignoreCase = true)) {
                handler.removeCallbacks(autoCollapseRunnable)
                handler.postDelayed(autoCollapseRunnable, 2800L)
            }
        }
    }

    companion object {
        @Volatile
        var instance: NexoraDynamicIslandOverlayService? = null
            private set

        const val EXTRA_STATE = "island_state"
        const val EXTRA_MESSAGE = "island_message"
        const val EXTRA_PROGRESS = "island_progress"
        const val EXTRA_MUTED = "island_muted"
        const val ACTION_TOGGLE_MUTE = "ai.nexora.sky.ACTION_TOGGLE_MUTE"
    }
}
