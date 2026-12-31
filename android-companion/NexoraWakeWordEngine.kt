package ai.nexora.sky

import java.util.Locale
import kotlin.math.min

/**
 * Lightweight on-device "Hey NEXORA" wake-word detector with Telugu-accented
 * English phonetic matching, bounded Levenshtein fuzzy matching, and confidence scoring.
 *
 * Privacy guarantee:
 * - Matching runs strictly on-device against local transcripts / offline keyword engine.
 * - Zero continuous audio streaming to cloud servers is performed for wake-word detection.
 * - Includes an explicit interface hook (OfflineKeywordProvider) so you can plug in
 *   Porcupine (Picovoice) or Vosk on-device acoustic models when packaging the APK.
 */
data class WakeWordResult(
    val matched: Boolean,
    val wakePhrase: String? = null,
    val commandText: String = "",
    val confidence: Double = 0.0,
    val matchKind: String = "none",
    val reason: String = "",
)

interface OfflineKeywordProvider {
    fun start(onWakeDetected: () -> Unit): Boolean
    fun stop()
}

object NexoraWakeWordEngine {

    private const val DEFAULT_MIN_CONFIDENCE = 0.72
    private const val TARGET_RAW = "nexora"

    private val WAKE_PHRASES = listOf(
        "hey nexora" to 0.99,
        "ok nexora" to 0.98,
        "okay nexora" to 0.98,
        "hi nexora" to 0.97,
        "hay nexora" to 0.95,
        "hey nexara" to 0.95,
        "hey nexura" to 0.95,
        "hey next aura" to 0.90,
        "hey nex aura" to 0.90,
        "hey next ora" to 0.90,
        "hey next hora" to 0.89,
        "hey neck sora" to 0.88,
        "hey neksora" to 0.90,
        "hey naxora" to 0.89,
        "hey lexora" to 0.86,
        "hey nakshora" to 0.87,
        "hey nexo" to 0.82,
        "hey nexa" to 0.82,
        "ok next aura" to 0.89,
        "a nexora" to 0.85,
        "he nexora" to 0.85,
        "ey nexora" to 0.84,
        "nexora sky" to 0.92,
        "హే నెక్సోరా" to 0.98,
        "ఓకే నెక్సోరా" to 0.98,
        "నెక్సోరా" to 0.92,
        "हे नेक्सोरा" to 0.98,
        "ओके नेक्सोरा" to 0.98,
        "नेक्सोरा" to 0.92,
    )

    private val TRIGGERS = setOf("hey", "hi", "hay", "he", "ey", "a", "ok", "okay", "hello")
    private val BLOCKED_NAMES = setOf("alexa", "siri", "cortana", "bixby", "google", "aurora", "flora")
    private val LEADING_FILLER = Regex("^[,.:;!?\\s-]+")
    private val EDGE_PUNCT = Regex("^[^a-z0-9\\u0C00-\\u0C7F\\u0900-\\u097F]+|[^a-z0-9\\u0C00-\\u0C7F\\u0900-\\u097F]+$")

    private fun normalizePhonetic(word: String): String {
        return word.lowercase(Locale.ROOT)
            .replace("ph", "f")
            .replace("sh", "s")
            .replace("x", "ks")
            .replace("k", "c")
            .replace("aa", "a")
            .replace("oo", "o")
            .replace(Regex("au|aw"), "o")
            .replace(Regex("h(?=[aeiou])"), "")
            .replace(Regex("(.)\\1+"), "$1")
    }

    private fun levenshtein(a: String, b: String): Int {
        val m = a.length
        val n = b.length
        if (m == 0) return n
        if (n == 0) return m
        val prev = IntArray(n + 1) { it }
        val curr = IntArray(n + 1)
        for (i in 1..m) {
            curr[0] = i
            for (j in 1..n) {
                val cost = if (a[i - 1] == b[j - 1]) 0 else 1
                curr[j] = min(min(prev[j] + 1, curr[j - 1] + 1), prev[j - 1] + cost)
            }
            System.arraycopy(curr, 0, prev, 0, n + 1)
        }
        return prev[n]
    }

    private fun similarity(a: String, b: String): Double {
        val maxLen = maxOf(a.length, b.length)
        if (maxLen == 0) return 1.0
        return 1.0 - (levenshtein(a, b).toDouble() / maxLen.toDouble())
    }

    fun detect(rawTranscript: String, minConfidence: Double = DEFAULT_MIN_CONFIDENCE): WakeWordResult {
        val trimmed = rawTranscript.trim()
        if (trimmed.isEmpty()) {
            return WakeWordResult(matched = false, reason = "Empty transcript")
        }
        val lower = trimmed.lowercase(Locale.ROOT)

        for ((phrase, conf) in WAKE_PHRASES) {
            val idx = lower.indexOf(phrase)
            if (idx >= 0 && conf >= minConfidence) {
                val after = trimmed.substring((idx + phrase.length).coerceAtMost(trimmed.length))
                    .replaceFirst(LEADING_FILLER, "")
                    .trim()
                return WakeWordResult(
                    matched = true,
                    wakePhrase = phrase,
                    commandText = after,
                    confidence = conf,
                    matchKind = if (phrase.contains("nexora") || phrase.any { it.code >= 0x0900 }) "exact" else "phonetic",
                    reason = "Matched phrase \"$phrase\"",
                )
            }
        }

        // Bounded fuzzy matching strictly for "nexora" phonetic variants
        val tokens = trimmed.split(Regex("\\s+")).filter { it.isNotEmpty() }
        val targetPhon = normalizePhonetic(TARGET_RAW)
        for (i in tokens.indices) {
            val first = tokens[i].lowercase(Locale.ROOT).replace(EDGE_PUNCT, "")
            if (!TRIGGERS.contains(first)) continue

            val candidates = mutableListOf<Pair<Int, String>>()
            if (i + 1 < tokens.size) {
                val t1 = tokens[i + 1].lowercase(Locale.ROOT).replace(EDGE_PUNCT, "")
                if (t1.isNotEmpty()) candidates.add(i + 1 to t1)
                if (i + 2 < tokens.size) {
                    val t2 = tokens[i + 2].lowercase(Locale.ROOT).replace(EDGE_PUNCT, "")
                    if (t2.isNotEmpty() && t1.length <= 5 && t2.length <= 5) {
                        candidates.add(i + 2 to (t1 + t2))
                    }
                }
            }

            for ((endIdx, cand) in candidates) {
                if (BLOCKED_NAMES.contains(cand)) continue
                if (cand.length !in 4..10) continue
                val score = maxOf(
                    similarity(cand, TARGET_RAW),
                    similarity(normalizePhonetic(cand), targetPhon),
                )
                val startsRight = cand.first() in listOf('n', 'm', 'l')
                val hasXR = cand.any { it in "xkrzs" } && cand.any { it in "ra" }
                if (score >= minConfidence && startsRight && hasXR) {
                    var nextIdx = endIdx + 1
                    if (nextIdx < tokens.size) {
                        val suffix = tokens[nextIdx].lowercase(Locale.ROOT).replace(EDGE_PUNCT, "")
                        if (suffix == "sky" || suffix == "ai") nextIdx += 1
                    }
                    val after = tokens.drop(nextIdx).joinToString(" ").replaceFirst(LEADING_FILLER, "").trim()
                    val boost = if (first in setOf("hey", "hi", "ok", "okay")) 0.04 else 0.0
                    val finalConf = min(0.95, score + boost)
                    return WakeWordResult(
                        matched = true,
                        wakePhrase = "Hey NEXORA",
                        commandText = after,
                        confidence = finalConf,
                        matchKind = "fuzzy",
                        reason = "Matched phonetic variant \"$first $cand\"",
                    )
                }
            }
        }

        return WakeWordResult(matched = false, reason = "No wake phrase detected")
    }
}
