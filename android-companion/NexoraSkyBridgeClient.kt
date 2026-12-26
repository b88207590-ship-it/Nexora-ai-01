package ai.nexora.sky

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder

/**
 * WebSocket bridge connecting Android Companion to /api/sky/companion?role=android.
 */
class NexoraSkyBridgeClient(
    private val serverWsUrl: String,
    private val deviceToken: String,
    private val onStatus: (String) -> Unit,
) {
    private val client = OkHttpClient()
    private var ws: WebSocket? = null

    fun connect() {
        val encodedToken = URLEncoder.encode(deviceToken.trim(), "UTF-8")
        val fullUrl = "$serverWsUrl?token=$encodedToken&role=android&os=Android&version=1.0.0"
        val request = Request.Builder().url(fullUrl).build()
        ws = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                onStatus("Connected to NEXORA SKY")
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handleServerMessage(text)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onStatus("Disconnected")
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                onStatus("Connection failed: ${t.message ?: "unknown"}")
            }
        })
    }

    private fun handleServerMessage(raw: String) {
        val msg = runCatching { JSONObject(raw) }.getOrNull() ?: return
        if (msg.optString("type") != "execute_action") return
        val taskId = msg.optString("taskId")
        val step = msg.optJSONObject("step") ?: return
        val stepId = step.optString("id")
        val actionType = step.optString("type")
        val svc = NexoraAccessibilityService.instance

        if (svc == null) {
            sendResult(taskId, stepId, false, "Enable NEXORA SKY Accessibility Service in Android Settings.")
            return
        }

        val ok = when (actionType) {
            "open_app" -> svc.launchAllowlistedApp(step.optString("app"))
            "click" -> svc.performTap(step.optDouble("x", 0.5).toFloat(), step.optDouble("y", 0.5).toFloat(), false)
            "double_click" -> svc.performTap(step.optDouble("x", 0.5).toFloat(), step.optDouble("y", 0.5).toFloat(), true)
            "drag" -> svc.performDrag(
                step.optDouble("x", 0.4).toFloat(),
                step.optDouble("y", 0.4).toFloat(),
                step.optDouble("toX", 0.6).toFloat(),
                step.optDouble("toY", 0.6).toFloat(),
            )
            "scroll" -> svc.performScroll(step.optDouble("deltaY", 400.0).toFloat())
            "click_element" -> svc.clickNodeByText(step.optString("text", step.optString("label")))
            "type_text", "fill_input" -> svc.typeIntoFocusedField(step.optString("text"))
            "go_back" -> svc.performGoBack()
            else -> false
        }
        sendResult(
            taskId,
            stepId,
            ok,
            if (ok) "Executed $actionType on Android." else "Action $actionType could not be executed on Android.",
        )
    }

    fun sendActiveContext(activeApp: String) {
        val payload = JSONObject()
            .put("type", "active_context")
            .put("activeApp", activeApp)
        ws?.send(payload.toString())
    }

    fun sendVoiceCommand(command: String, language: String = "en-IN") {
        val clean = command.trim()
        if (clean.isEmpty()) return
        val payload = JSONObject()
            .put("type", "voice_command")
            .put("command", clean)
            .put("language", language)
        ws?.send(payload.toString())
    }

    private fun sendResult(taskId: String, stepId: String, ok: Boolean, message: String) {
        val payload = JSONObject()
            .put("type", "action_result")
            .put("taskId", taskId)
            .put("stepId", stepId)
            .put("ok", ok)
            .put("message", message)
        ws?.send(payload.toString())
    }

    fun disconnect() {
        NexoraOverlayCursorService.instance?.hide()
        ws?.close(1000, "User disconnected")
        ws = null
    }
}
