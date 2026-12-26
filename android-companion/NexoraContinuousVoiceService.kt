package ai.nexora.sky

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import kotlin.math.min
import kotlin.math.pow

/**
 * Persistent continuous voice listening loop for Android while SKY is ON.
 *
 * Guarantees:
 * - Single active SpeechRecognizer instance on the main thread.
 * - Immediately restarts after every completed command or recoverable error.
 * - Suppresses duplicate consecutive final transcripts within dedupeWindowMs.
 * - NEVER silently restarts if RECORD_AUDIO permission is denied or revoked.
 * - stop() (SKY OFF) cancels all pending retries and releases the microphone immediately.
 */
class NexoraContinuousVoiceListener(
    private val context: Context,
    private val languageTag: String = "en-IN",
    private val onCommand: (String, String) -> Unit,
    private val onStatus: (String) -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var enabled = false
    private var retryAttempt = 0
    private var lastFinalNormalized = ""
    private var lastFinalAtMs = 0L
    private var pendingRestartRunnable: Runnable? = null

    private val dedupeWindowMs = 2500L
    private val restartDelayMs = 200L
    private val baseBackoffMs = 300L
    private val maxBackoffMs = 4500L

    fun start(): Boolean {
        if (!hasAudioPermission()) {
            onStatus("Grant Microphone permission to enable continuous voice listening.")
            return false
        }
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            onStatus("Speech recognition service unavailable on this device.")
            return false
        }
        enabled = true
        retryAttempt = 0
        mainHandler.post { ensureRecognizerStarted() }
        return true
    }

    fun stop() {
        enabled = false
        retryAttempt = 0
        lastFinalNormalized = ""
        lastFinalAtMs = 0L
        mainHandler.post {
            clearPendingRestart()
            destroyRecognizer()
        }
    }

    private fun hasAudioPermission(): Boolean {
        return context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun ensureRecognizerStarted() {
        if (!enabled) return
        if (!hasAudioPermission()) {
            enabled = false
            destroyRecognizer()
            onStatus("Microphone permission revoked — voice listening stopped.")
            return
        }
        if (recognizer != null) return

        val rec = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = rec
        rec.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                onStatus("SKY ON · Listening continuously")
            }

            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}

            override fun onEndOfSpeech() {
                // Keep enabled; onResults or onError will restart the loop cleanly.
            }

            override fun onError(error: Int) {
                destroyRecognizer()
                if (!enabled) return

                if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                    enabled = false
                    clearPendingRestart()
                    onStatus("Microphone permission denied — voice listening stopped.")
                    return
                }

                val delay = if (
                    error == SpeechRecognizer.ERROR_NO_MATCH ||
                    error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                ) {
                    restartDelayMs
                } else {
                    computeBackoffMs()
                }
                scheduleRestart(delay)
            }

            override fun onResults(results: Bundle?) {
                retryAttempt = 0
                val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                val utterance = matches?.firstOrNull()?.trim().orEmpty()
                destroyRecognizer()

                if (utterance.isNotEmpty() && !isDuplicate(utterance)) {
                    lastFinalNormalized = normalize(utterance)
                    lastFinalAtMs = SystemClock.elapsedRealtime()
                    onCommand(utterance, languageTag)
                }

                if (enabled) {
                    scheduleRestart(restartDelayMs)
                }
            }

            override fun onPartialResults(partialResults: Bundle?) {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
        }

        runCatching { rec.startListening(intent) }
            .onFailure {
                destroyRecognizer()
                if (enabled) scheduleRestart(computeBackoffMs())
            }
    }

    private fun scheduleRestart(delayMs: Long) {
        if (!enabled) return
        clearPendingRestart()
        val task = Runnable {
            pendingRestartRunnable = null
            if (enabled) ensureRecognizerStarted()
        }
        pendingRestartRunnable = task
        mainHandler.postDelayed(task, delayMs)
    }

    private fun clearPendingRestart() {
        pendingRestartRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingRestartRunnable = null
    }

    private fun destroyRecognizer() {
        val current = recognizer ?: return
        recognizer = null
        runCatching {
            current.cancel()
            current.destroy()
        }
    }

    private fun computeBackoffMs(): Long {
        val exp = min(retryAttempt, 5)
        retryAttempt += 1
        return min(maxBackoffMs, (baseBackoffMs * 2.0.pow(exp)).toLong())
    }

    private fun normalize(text: String): String {
        return text.lowercase().replace(Regex("\\s+"), " ").trim()
    }

    private fun isDuplicate(text: String): Boolean {
        val norm = normalize(text)
        if (norm.isEmpty()) return true
        val elapsed = SystemClock.elapsedRealtime() - lastFinalAtMs
        return norm == lastFinalNormalized && elapsed in 0..dedupeWindowMs
    }
}
