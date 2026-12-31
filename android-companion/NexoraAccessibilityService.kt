package ai.nexora.sky

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.net.Uri
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Authorized Android Accessibility bridge for NEXORA SKY.
 * Finds real UI nodes, syncs the SYSTEM_ALERT_WINDOW overlay cursor to actual gesture coordinates,
 * and performs tap, double-tap, drag, scroll, typing, go-back, and allowlisted app launches.
 */
class NexoraAccessibilityService : AccessibilityService() {

    private var bridgeClient: NexoraSkyBridgeClient? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val pkg = event?.packageName?.toString() ?: return
        bridgeClient?.sendActiveContext(activeApp = pkg)
    }

    override fun onInterrupt() {
        NexoraOverlayCursorService.instance?.hide()
    }

    override fun onDestroy() {
        instance = null
        NexoraOverlayCursorService.instance?.hide()
        bridgeClient?.disconnect()
        super.onDestroy()
    }

    fun attachBridge(client: NexoraSkyBridgeClient) {
        bridgeClient = client
    }

    fun launchAllowlistedApp(appId: String): Boolean {
        val packageName = ALLOWED_PACKAGES[appId.lowercase()] ?: return false
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName) ?: return false
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launchIntent)
        return true
    }

    /**
     * Opens Google Play Store search for an app so the user can review and tap Install.
     * Never silently installs apps or bypasses Play Store protections.
     */
    fun openPlayStoreSearch(appName: String): Boolean {
        val clean = appName.trim()
        if (clean.isEmpty()) return false
        val encoded = Uri.encode(clean)
        val marketIntent = Intent(Intent.ACTION_VIEW, Uri.parse("market://search?q=$encoded&c=apps"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching {
            startActivity(marketIntent)
            true
        }.getOrElse {
            val webIntent = Intent(
                Intent.ACTION_VIEW,
                Uri.parse("https://play.google.com/store/search?q=$encoded&c=apps"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            runCatching {
                startActivity(webIntent)
                true
            }.getOrDefault(false)
        }
    }

    /**
     * Opens WhatsApp with a pre-filled draft message so the user always approves and taps Send.
     * Never bypasses WhatsApp confirmation or automates blind message sending.
     */
    fun openWhatsAppDraft(messageText: String, phoneDigitsOnly: String? = null): Boolean {
        val encodedText = Uri.encode(messageText.trim())
        val digits = phoneDigitsOnly?.filter { it.isDigit() }.orEmpty()
        val url = if (digits.isNotEmpty()) {
            "https://api.whatsapp.com/send?phone=$digits&text=$encodedText"
        } else {
            "https://api.whatsapp.com/send?text=$encodedText"
        }
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching {
            startActivity(intent)
            true
        }.getOrDefault(false)
    }

    fun performGoBack(): Boolean = performGlobalAction(GLOBAL_ACTION_BACK)

    fun clickNodeByText(query: String): Boolean {
        val root = rootInActiveWindow ?: return false
        val matches = root.findAccessibilityNodeInfosByText(query)
        val node = matches?.firstOrNull() ?: return false
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        val dm = resources.displayMetrics
        val nx = bounds.centerX().toFloat() / dm.widthPixels.coerceAtLeast(1)
        val ny = bounds.centerY().toFloat() / dm.heightPixels.coerceAtLeast(1)
        NexoraOverlayCursorService.instance?.showAt(nx, ny)
        return if (node.isClickable) {
            node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        } else {
            performTap(nx, ny)
        }
    }

    fun typeIntoFocusedField(text: String): Boolean {
        val focused = rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        return focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    fun performTap(normX: Float, normY: Float, doubleTap: Boolean = false): Boolean {
        val dm = resources.displayMetrics
        val x = normX.coerceIn(0f, 1f) * dm.widthPixels
        val y = normY.coerceIn(0f, 1f) * dm.heightPixels
        NexoraOverlayCursorService.instance?.showAt(normX, normY)
        val path = Path().apply { moveTo(x, y) }
        val builder = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, 60L))
        if (doubleTap) {
            builder.addStroke(GestureDescription.StrokeDescription(path, 140L, 60L))
        }
        return dispatchGesture(builder.build(), null, null)
    }

    fun performDrag(x1: Float, y1: Float, x2: Float, y2: Float): Boolean {
        val dm = resources.displayMetrics
        NexoraOverlayCursorService.instance?.showAt(x1, y1)
        val path = Path().apply {
            moveTo(x1.coerceIn(0f, 1f) * dm.widthPixels, y1.coerceIn(0f, 1f) * dm.heightPixels)
            lineTo(x2.coerceIn(0f, 1f) * dm.widthPixels, y2.coerceIn(0f, 1f) * dm.heightPixels)
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, 320L))
            .build()
        return dispatchGesture(gesture, null, null)
    }

    fun performScroll(deltaY: Float): Boolean {
        val startY = if (deltaY >= 0) 0.72f else 0.30f
        val endY = if (deltaY >= 0) 0.28f else 0.74f
        return performDrag(0.5f, startY, 0.5f, endY)
    }

    companion object {
        @Volatile
        var instance: NexoraAccessibilityService? = null
            private set

        private val ALLOWED_PACKAGES = mapOf(
            "chrome" to "com.android.chrome",
            "youtube" to "com.google.android.youtube",
            "instagram" to "com.instagram.android",
            "whatsapp" to "com.whatsapp",
            "gmail" to "com.google.android.gm",
            "maps" to "com.google.android.apps.maps",
            "settings" to "com.android.settings",
            "camera" to "com.android.camera",
            "spotify" to "com.spotify.music",
        )
    }
}
