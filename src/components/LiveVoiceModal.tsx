import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  SlidersHorizontal,
  Video,
  VideoOff,
  Volume2,
  X,
} from 'lucide-react';
import { downsampleFloat32ToPcm16Base64, PcmPlaybackQueue } from '../lib/audio';
import {
  getBrowserSpeechRecognitionCtor,
  type SpeechRecognitionLike,
} from '../lib/continuousVoiceManager';
import {
  captureVisionFrameBase64,
  detectLivePlatformCapabilities,
  enumerateCameraInventory,
  getNativeAndroidScreenBridge,
  mapMediaError,
  requestCameraStream,
  requestMicrophoneStream,
  requestScreenShareStream,
  stopMediaStream,
  type CameraMode,
  type LivePlatformCapabilities,
} from '../lib/liveMediaController';
import type { LiveConnectionState, VoiceName } from '../types';
import { LiveOrbCanvas } from './LiveOrbCanvas';
import { NexoraBrandMark } from './NexoraBrandMark';
import { VoiceSettingsPanel } from './VoiceSettingsPanel';

interface LiveVoiceModalProps {
  open: boolean;
  voiceName: VoiceName;
  supabaseAccessToken?: string | null;
  isFirebaseSignedIn?: boolean;
  onVoiceChange?: (providerVoiceId: VoiceName) => void;
  onClose: () => void;
}

const STATUS_LABELS: Record<LiveConnectionState, string> = {
  idle: 'Ready',
  connecting: 'Connecting…',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  muted: 'Muted',
  ended: 'Session ended',
  error: 'Connection unavailable',
};

const FRAME_CAPTURE_INTERVAL_MS = 1000;
const NOTICE_AUTO_HIDE_MS = 5500;

function appendTranscriptChunk(prev: string, incoming: string): string {
  if (!incoming) return prev;
  if (!prev) return incoming;
  if (incoming.startsWith(prev)) return incoming;
  return prev + incoming;
}

export function LiveVoiceModal({
  open,
  voiceName,
  supabaseAccessToken = null,
  isFirebaseSignedIn = false,
  onVoiceChange,
  onClose,
}: LiveVoiceModalProps) {
  const [phase, setPhase] = useState<'settings' | 'live'>('live');
  const [liveState, setLiveState] = useState<LiveConnectionState>('connecting');
  const [callActive, setCallActive] = useState(true);
  const [callSeconds, setCallSeconds] = useState(0);
  const [micHardwareOn, setMicHardwareOn] = useState(true);
  const [micStreamReady, setMicStreamReady] = useState(false);
  const [muted, setMuted] = useState(false);
  const [cameraMode, setCameraMode] = useState<CameraMode>('off');
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [screenAudioShared, setScreenAudioShared] = useState(false);
  const [nativeScreenPreview, setNativeScreenPreview] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<LivePlatformCapabilities>(() =>
    detectLivePlatformCapabilities(),
  );
  const [userTranscript, setUserTranscript] = useState('');
  const [assistantTranscript, setAssistantTranscript] = useState('');
  const [captionRole, setCaptionRole] = useState<'user' | 'assistant' | null>(null);
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [controlNotice, setControlNotice] = useState<string | null>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);

  const audioLevelRef = useRef(0);
  const mutedRef = useRef(false);
  const micHardwareOnRef = useRef(true);
  const turnFinishedRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const backCameraStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const backVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const nativeScreenFrameRef = useRef<string | null>(null);
  const frameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const captionClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPlaybackStartRef = useRef(0);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playbackRef = useRef<PcmPlaybackQueue | null>(null);
  const speakingDrainTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackActiveRef = useRef(false);
  const fallbackRecRef = useRef<SpeechRecognitionLike | null>(null);
  const fallbackAbortRef = useRef<AbortController | null>(null);
  const fallbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const fallbackAudioUrlRef = useRef<string | null>(null);
  const fallbackBufferSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const fallbackHistoryRef = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const fallbackBusyRef = useRef(false);
  const fallbackRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackInterimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackPendingTextRef = useRef('');
  const fallbackSpeakingRef = useRef(false);
  const fallbackSubmitRef = useRef<((text: string) => void) | null>(null);
  const thinkingFillerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fillerSpokenRef = useRef(false);
  const bargeInFramesRef = useRef(0);
  const userTranscriptRef = useRef('');
  const assistantTranscriptRef = useRef('');
  const cameraModeRef = useRef<CameraMode>('off');
  const screenOnRef = useRef(false);

  const cameraOn = cameraMode === 'back';

  useEffect(() => {
    setCapabilities(detectLivePlatformCapabilities());
  }, [open]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    micHardwareOnRef.current = micHardwareOn;
  }, [micHardwareOn]);

  useEffect(() => {
    userTranscriptRef.current = userTranscript;
  }, [userTranscript]);

  useEffect(() => {
    assistantTranscriptRef.current = assistantTranscript;
  }, [assistantTranscript]);

  useEffect(() => {
    cameraModeRef.current = cameraMode;
  }, [cameraMode]);

  useEffect(() => {
    screenOnRef.current = screenOn;
  }, [screenOn]);

  // Live call duration timer (ticks strictly while a real session is active)
  useEffect(() => {
    if (!open || !callActive || phase !== 'live' || liveState === 'ended' || liveState === 'error' || liveState === 'idle') {
      return;
    }
    const timer = setInterval(() => {
      setCallSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [open, callActive, phase, liveState]);

  const showControlNotice = useCallback((message: string) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setControlNotice(message);
    noticeTimerRef.current = setTimeout(() => {
      setControlNotice(null);
      noticeTimerRef.current = null;
    }, NOTICE_AUTO_HIDE_MS);
  }, []);

  const clearCaptionTimer = useCallback(() => {
    if (captionClearTimerRef.current) {
      clearTimeout(captionClearTimerRef.current);
      captionClearTimerRef.current = null;
    }
  }, []);

  const clearCaptions = useCallback(() => {
    clearCaptionTimer();
    setUserTranscript('');
    setAssistantTranscript('');
    setCaptionRole(null);
  }, [clearCaptionTimer]);

  const scheduleCaptionClear = useCallback(
    (delayMs = 1600) => {
      clearCaptionTimer();
      captionClearTimerRef.current = setTimeout(() => {
        captionClearTimerRef.current = null;
        setUserTranscript('');
        setAssistantTranscript('');
        setCaptionRole(null);
      }, delayMs);
    },
    [clearCaptionTimer],
  );

  const stopAllCameras = useCallback(() => {
    stopMediaStream(backCameraStreamRef.current);
    backCameraStreamRef.current = null;
    if (backVideoRef.current) backVideoRef.current.srcObject = null;
    setCameraMode('off');
  }, []);

  const stopScreenStream = useCallback(() => {
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
    const bridge = getNativeAndroidScreenBridge();
    try {
      bridge?.stopScreenShare?.();
    } catch {
      // Ignore native bridge stop errors
    }
    nativeScreenFrameRef.current = null;
    setNativeScreenPreview(null);
    setScreenAudioShared(false);
    setScreenOn(false);
  }, []);

  const releaseMicrophoneHardware = useCallback(() => {
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      sourceNodeRef.current = null;
    }
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
        processorRef.current.onaudioprocess = null;
      } catch {
        // Ignore
      }
      processorRef.current = null;
    }
    if (inputCtxRef.current && inputCtxRef.current.state !== 'closed') {
      void inputCtxRef.current.close().catch(() => {});
    }
    inputCtxRef.current = null;
    stopMediaStream(mediaStreamRef.current);
    mediaStreamRef.current = null;
    setMicStreamReady(false);
    audioLevelRef.current = 0;
  }, []);

  const teardownSession = useCallback(() => {
    clearCaptionTimer();
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    if (speakingDrainTimerRef.current) {
      clearTimeout(speakingDrainTimerRef.current);
      speakingDrainTimerRef.current = null;
    }
    if (fallbackRestartTimerRef.current) {
      clearTimeout(fallbackRestartTimerRef.current);
      fallbackRestartTimerRef.current = null;
    }
    if (fallbackInterimTimerRef.current) {
      clearTimeout(fallbackInterimTimerRef.current);
      fallbackInterimTimerRef.current = null;
    }
    if (thinkingFillerTimerRef.current) {
      clearTimeout(thinkingFillerTimerRef.current);
      thinkingFillerTimerRef.current = null;
    }
    fallbackPendingTextRef.current = '';
    fallbackSpeakingRef.current = false;
    fillerSpokenRef.current = false;
    bargeInFramesRef.current = 0;
    fallbackActiveRef.current = false;
    fallbackBusyRef.current = false;
    fallbackAbortRef.current?.abort();
    fallbackAbortRef.current = null;
    if (fallbackRecRef.current) {
      try {
        fallbackRecRef.current.onresult = null;
        fallbackRecRef.current.onend = null;
        fallbackRecRef.current.onerror = null;
        fallbackRecRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      fallbackRecRef.current = null;
    }
    if (fallbackBufferSourceRef.current) {
      try {
        fallbackBufferSourceRef.current.stop();
      } catch {
        // Ignore
      }
      fallbackBufferSourceRef.current = null;
    }
    if (fallbackAudioRef.current) {
      try {
        fallbackAudioRef.current.pause();
      } catch {
        // Ignore
      }
      fallbackAudioRef.current = null;
    }
    if (fallbackAudioUrlRef.current) {
      URL.revokeObjectURL(fallbackAudioUrlRef.current);
      fallbackAudioUrlRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    if (frameIntervalRef.current) {
      clearInterval(frameIntervalRef.current);
      frameIntervalRef.current = null;
    }

    try {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'end' }));
      }
      wsRef.current?.close();
    } catch {
      // Ignore
    }
    wsRef.current = null;

    releaseMicrophoneHardware();
    stopAllCameras();
    stopScreenStream();

    playbackRef.current?.dispose();
    playbackRef.current = null;
    audioLevelRef.current = 0;
  }, [clearCaptionTimer, releaseMicrophoneHardware, stopAllCameras, stopScreenStream]);

  // Register native Android MediaProjection frame & state bridge callbacks when available
  useEffect(() => {
    if (!open) return;
    window.__nexoraNativeScreenFrame = (base64Jpeg: string) => {
      if (!base64Jpeg) return;
      nativeScreenFrameRef.current = base64Jpeg;
      setNativeScreenPreview(`data:image/jpeg;base64,${base64Jpeg}`);
    };
    window.__nexoraNativeScreenState = (state, message) => {
      if (state === 'active') {
        setScreenOn(true);
        setScreenAudioShared(false);
        setControlNotice(null);
      } else {
        nativeScreenFrameRef.current = null;
        setNativeScreenPreview(null);
        setScreenOn(false);
        if (message) showControlNotice(message);
      }
    };
    return () => {
      delete window.__nexoraNativeScreenFrame;
      delete window.__nexoraNativeScreenState;
    };
  }, [open, showControlNotice]);

  // Attach active Back Camera stream to preview video element once rendered
  useEffect(() => {
    if (cameraMode === 'back' && backVideoRef.current && backCameraStreamRef.current) {
      backVideoRef.current.srcObject = backCameraStreamRef.current;
      void backVideoRef.current.play().catch(() => {});
    }
  }, [cameraMode]);

  useEffect(() => {
    if (screenOn && screenVideoRef.current && screenStreamRef.current) {
      screenVideoRef.current.srcObject = screenStreamRef.current;
      void screenVideoRef.current.play().catch(() => {});
    }
  }, [screenOn]);

  // Periodically send live camera/dual-camera/screen-share JPEG frames ONLY when explicitly enabled
  useEffect(() => {
    if (frameIntervalRef.current) {
      clearInterval(frameIntervalRef.current);
      frameIntervalRef.current = null;
    }
    if (!open || !callActive || (!cameraOn && !screenOn)) return;

    if (!frameCanvasRef.current) {
      frameCanvasRef.current = document.createElement('canvas');
    }

    frameIntervalRef.current = setInterval(() => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const canvas = frameCanvasRef.current;
      if (!canvas) return;
      const base64 = captureVisionFrameBase64({
        canvas,
        screenVideo: screenVideoRef.current,
        frontVideo: null,
        backVideo: backVideoRef.current,
        screenOn,
        cameraMode,
        nativeScreenFrameBase64: nativeScreenFrameRef.current,
      });
      if (base64 && base64.length <= 490_000) {
        try {
          ws.send(
            JSON.stringify({
              type: 'video',
              mimeType: 'image/jpeg',
              data: base64,
            }),
          );
        } catch {
          // Ignore transient frame send failure
        }
      }
    }, FRAME_CAPTURE_INTERVAL_MS);

    return () => {
      if (frameIntervalRef.current) {
        clearInterval(frameIntervalRef.current);
        frameIntervalRef.current = null;
      }
    };
  }, [open, callActive, cameraOn, cameraMode, screenOn]);

  // Open directly into an active Live Call; Voice Settings is accessible anytime via the top Settings button
  useEffect(() => {
    if (open) {
      setPhase('live');
      setCallActive(true);
      setCallSeconds(0);
      setMicHardwareOn(true);
      micHardwareOnRef.current = true;
      setErrorMessage(null);
      setControlNotice(null);
      clearCaptions();
      turnFinishedRef.current = false;
      setToolStatus(null);
      setMuted(false);
      mutedRef.current = false;
    }
  }, [open, clearCaptions]);

  useEffect(() => {
    if (!open || phase !== 'live' || !callActive) {
      teardownSession();
      if (!open || phase !== 'live') {
        setControlNotice(null);
      } else {
        setLiveState('ended');
      }
      return;
    }

    let cancelled = false;
    setLiveState('connecting');
    setErrorMessage(null);
    setControlNotice(null);
    clearCaptions();
    turnFinishedRef.current = false;
    setMuted(false);
    mutedRef.current = false;

    const start = async () => {
      const playback = new PcmPlaybackQueue();
      playbackRef.current = playback;
      // Eagerly unlock playback AudioContext inside open gesture so replies never play muted
      try {
        playback.ensureContext();
      } catch {
        // Retry lazily when audio arrives
      }

      const clearThinkingFiller = () => {
        if (thinkingFillerTimerRef.current) {
          clearTimeout(thinkingFillerTimerRef.current);
          thinkingFillerTimerRef.current = null;
        }
      };

      const stopAllOutputAudio = () => {
        clearThinkingFiller();
        if (speakingDrainTimerRef.current) {
          clearTimeout(speakingDrainTimerRef.current);
          speakingDrainTimerRef.current = null;
        }
        playback.stopAll();
        if (fallbackBufferSourceRef.current) {
          try {
            fallbackBufferSourceRef.current.stop();
          } catch {
            // Ignore
          }
          fallbackBufferSourceRef.current = null;
        }
        if (fallbackAudioRef.current) {
          try {
            fallbackAudioRef.current.pause();
            fallbackAudioRef.current.currentTime = 0;
          } catch {
            // Ignore
          }
          fallbackAudioRef.current = null;
        }
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          try {
            window.speechSynthesis.cancel();
          } catch {
            // Ignore
          }
        }
        fallbackSpeakingRef.current = false;
        audioLevelRef.current = 0;
      };

      const isTeluguContext = (hintText?: string): boolean => {
        const sample = hintText || userTranscriptRef.current || '';
        if (/[\u0C00-\u0C7F]/.test(sample)) return true;
        if (/\b(cheppu|cheppava|enti|enduku|ela|bagundi|avunu|kadu|nenu|meeru|miru|chala|unna|undi|telugu)\b/i.test(sample)) {
          return true;
        }
        return typeof navigator !== 'undefined' && /^te/i.test(navigator.language || '');
      };

      const speakShortPhrase = (phrase: string, telugu: boolean) => {
        if (cancelled || mutedRef.current || typeof window === 'undefined' || !('speechSynthesis' in window)) {
          return;
        }
        try {
          window.speechSynthesis.cancel();
          window.speechSynthesis.resume();
          const utter = new SpeechSynthesisUtterance(phrase);
          utter.lang = telugu ? 'te-IN' : 'en-IN';
          utter.rate = 1.02;
          utter.pitch = 1.0;
          const voices = window.speechSynthesis.getVoices();
          const matched = voices.find((v) =>
            telugu ? /^te\b/i.test(v.lang) : /^en-(IN|US|GB)\b/i.test(v.lang),
          );
          if (matched) utter.voice = matched;
          window.speechSynthesis.speak(utter);
        } catch {
          // Ignore browser TTS restriction
        }
      };

      const scheduleThinkingFiller = (hintText?: string) => {
        clearThinkingFiller();
        if (fillerSpokenRef.current || cancelled || mutedRef.current) return;
        thinkingFillerTimerRef.current = setTimeout(() => {
          thinkingFillerTimerRef.current = null;
          if (cancelled || mutedRef.current || fillerSpokenRef.current) return;
          if (fallbackSpeakingRef.current || playback.isPlaying()) return;
          fillerSpokenRef.current = true;
          const telugu = isTeluguContext(hintText);
          const phrase = telugu ? 'ఒక్క నిమిషం, చూస్తున్నాను...' : 'One moment, let me check...';
          setToolStatus(phrase);
          speakShortPhrase(phrase, telugu);
        }, 4600);
      };

      const scheduleListeningAfterPlayback = () => {
        if (speakingDrainTimerRef.current) {
          clearTimeout(speakingDrainTimerRef.current);
          speakingDrainTimerRef.current = null;
        }
        const rem = playback.getRemainingPlaybackMs();
        if (rem > 40) {
          speakingDrainTimerRef.current = setTimeout(() => {
            if (!cancelled && !fallbackActiveRef.current) {
              setLiveState(mutedRef.current ? 'muted' : 'listening');
              scheduleCaptionClear(1400);
            }
          }, rem + 80);
        } else {
          setLiveState(mutedRef.current ? 'muted' : 'listening');
          scheduleCaptionClear(1400);
        }
      };

      // Turn-based real-speech fallback when /api/live real-time WS is unavailable
      const getFallbackMoodProsody = (mood?: string): { rate: number; pitch: number } => {
        switch ((mood || '').toLowerCase()) {
          case 'excited':
            return { rate: 1.08, pitch: 1.08 };
          case 'happy':
            return { rate: 1.04, pitch: 1.05 };
          case 'playful':
            return { rate: 1.06, pitch: 1.06 };
          case 'curious':
            return { rate: 1.02, pitch: 1.03 };
          case 'sad':
            return { rate: 0.89, pitch: 0.94 };
          case 'stressed':
            return { rate: 0.9, pitch: 0.96 };
          case 'angry':
            return { rate: 0.93, pitch: 0.95 };
          case 'tired':
            return { rate: 0.87, pitch: 0.93 };
          case 'calm':
            return { rate: 0.92, pitch: 0.98 };
          case 'serious':
            return { rate: 0.95, pitch: 0.95 };
          case 'confident':
            return { rate: 0.99, pitch: 0.98 };
          default:
            return { rate: 1.0, pitch: 1.0 };
        }
      };

      const speakFallbackReply = async (text: string, detectedMood?: string): Promise<void> => {
        const cleaned = text.trim();
        if (!cleaned || cancelled || !fallbackActiveRef.current) return;
        clearThinkingFiller();
        setToolStatus(null);
        fallbackSpeakingRef.current = true;
        setLiveState('speaking');
        audioLevelRef.current = 0.55;

        // Try real server TTS first (/api/tts) and decode via unlocked AudioContext for mobile reliability
        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (supabaseAccessToken) headers.Authorization = `Bearer ${supabaseAccessToken}`;
          const res = await fetch('/api/tts', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              text: cleaned,
              voiceId: voiceName,
              moodMode: 'auto',
              ...(detectedMood ? { detectedMood } : {}),
            }),
            signal: fallbackAbortRef.current?.signal,
          });
          if (res.ok) {
            const arrayBuf = await res.arrayBuffer();
            if (!cancelled && fallbackActiveRef.current && fallbackSpeakingRef.current && arrayBuf.byteLength > 200) {
              let playedOk = false;
              try {
                const ctx = playback.ensureContext();
                if (ctx.state === 'suspended') {
                  await ctx.resume().catch(() => {});
                }
                const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
                if (!cancelled && fallbackActiveRef.current && fallbackSpeakingRef.current) {
                  lastPlaybackStartRef.current = Date.now();
                  await new Promise<void>((resolve) => {
                    const src = ctx.createBufferSource();
                    src.buffer = decoded;
                    src.connect(ctx.destination);
                    fallbackBufferSourceRef.current = src;
                    src.onended = () => {
                      if (fallbackBufferSourceRef.current === src) fallbackBufferSourceRef.current = null;
                      playedOk = true;
                      resolve();
                    };
                    src.start(0);
                  });
                }
              } catch {
                playedOk = false;
              }

              if (!playedOk && !cancelled && fallbackActiveRef.current && fallbackSpeakingRef.current) {
                const mimeType = res.headers.get('content-type') || 'audio/wav';
                const blob = new Blob([arrayBuf], { type: mimeType });
                const url = URL.createObjectURL(blob);
                if (fallbackAudioUrlRef.current) URL.revokeObjectURL(fallbackAudioUrlRef.current);
                fallbackAudioUrlRef.current = url;
                playedOk = await new Promise<boolean>((resolve) => {
                  let settled = false;
                  let started = false;
                  const finish = (ok: boolean) => {
                    if (settled) return;
                    settled = true;
                    resolve(ok);
                  };
                  const audio = new Audio(url);
                  fallbackAudioRef.current = audio;
                  audio.onplaying = () => {
                    started = true;
                    lastPlaybackStartRef.current = Date.now();
                  };
                  audio.onended = () => finish(true);
                  audio.onerror = () => finish(false);
                  void audio.play().catch(() => finish(false));
                  setTimeout(() => {
                    if (!started) finish(false);
                  }, 3000);
                });
              }

              if (playedOk) {
                fallbackSpeakingRef.current = false;
                audioLevelRef.current = 0;
                return;
              }
            }
          }
        } catch {
          // Fall through to browser speechSynthesis
        }

        // Browser speechSynthesis fallback (picks Telugu voice, mood prosody & Chrome anti-freeze guard)
        if (
          !cancelled &&
          fallbackActiveRef.current &&
          fallbackSpeakingRef.current &&
          typeof window !== 'undefined' &&
          'speechSynthesis' in window
        ) {
          await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(safetyTimer);
              resolve();
            };
            const safetyTimer = setTimeout(finish, Math.max(8000, Math.min(45000, cleaned.length * 90)));
            try {
              window.speechSynthesis.cancel();
              window.speechSynthesis.resume();
              const utter = new SpeechSynthesisUtterance(cleaned.slice(0, 700));
              const isTelugu = /[\u0C00-\u0C7F]/.test(cleaned);
              utter.lang = isTelugu ? 'te-IN' : 'en-IN';
              const prosody = getFallbackMoodProsody(detectedMood);
              utter.rate = prosody.rate;
              utter.pitch = prosody.pitch;
              const voices = window.speechSynthesis.getVoices();
              const matched = voices.find((v) =>
                isTelugu ? /^te\b/i.test(v.lang) : /^en-(IN|US|GB)\b/i.test(v.lang),
              );
              if (matched) utter.voice = matched;
              utter.onend = finish;
              utter.onerror = finish;
              window.speechSynthesis.speak(utter);
            } catch {
              finish();
            }
          });
        }
        fallbackSpeakingRef.current = false;
        audioLevelRef.current = 0;
      };

      const startVoiceTurnFallback = (reason: string) => {
        if (cancelled || fallbackActiveRef.current) return;
        const Ctor = getBrowserSpeechRecognitionCtor();
        if (!Ctor) {
          setErrorMessage(reason || 'Real-time voice connection could not be established.');
          setLiveState('error');
          return;
        }
        fallbackActiveRef.current = true;
        fallbackHistoryRef.current = [];
        setErrorMessage(null);
        setLiveState(mutedRef.current ? 'muted' : 'listening');

        const submitFallbackTurn = (spokenRaw: string) => {
          const spoken = spokenRaw.trim();
          if (!spoken || cancelled || !fallbackActiveRef.current || mutedRef.current) return;
          if (fallbackInterimTimerRef.current) {
            clearTimeout(fallbackInterimTimerRef.current);
            fallbackInterimTimerRef.current = null;
          }
          fallbackPendingTextRef.current = '';

          // Instant barge-in: abort any in-flight response or active speech
          if (fallbackBusyRef.current || fallbackSpeakingRef.current) {
            fallbackAbortRef.current?.abort();
            stopAllOutputAudio();
          }

          clearCaptionTimer();
          setUserTranscript(spoken);
          setAssistantTranscript('');
          setCaptionRole('user');
          setToolStatus(null);
          fillerSpokenRef.current = false;
          fallbackBusyRef.current = true;
          setLiveState('thinking');
          scheduleThinkingFiller(spoken);

          void (async () => {
            const ctrl = new AbortController();
            fallbackAbortRef.current = ctrl;
            try {
              // Capture active Screen Share or Back Camera ONLY when enabled
              let visualAttachments: Array<{ mimeType: string; data: string }> | undefined;
              if (screenOnRef.current || cameraModeRef.current === 'back') {
                if (!frameCanvasRef.current) frameCanvasRef.current = document.createElement('canvas');
                const b64 = captureVisionFrameBase64({
                  canvas: frameCanvasRef.current,
                  screenVideo: screenVideoRef.current,
                  frontVideo: null,
                  backVideo: backVideoRef.current,
                  screenOn: screenOnRef.current,
                  cameraMode: cameraModeRef.current,
                  nativeScreenFrameBase64: nativeScreenFrameRef.current,
                });
                if (b64) {
                  visualAttachments = [{ mimeType: 'image/jpeg', data: b64 }];
                }
              }

              const history = [
                ...fallbackHistoryRef.current.slice(-8),
                {
                  role: 'user' as const,
                  content: spoken,
                  ...(visualAttachments ? { attachments: visualAttachments } : {}),
                },
              ];
              const headers: Record<string, string> = { 'Content-Type': 'application/json' };
              if (supabaseAccessToken) headers.Authorization = `Bearer ${supabaseAccessToken}`;
              const resp = await fetch('/api/chat', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                  messages: history,
                  responseStyle: 'concise',
                }),
                signal: ctrl.signal,
              });
              if (!resp.ok || !resp.body) {
                throw new Error('NEXORA AI voice response is unavailable right now.');
              }
              const reader = resp.body.getReader();
              const decoder = new TextDecoder();
              let buffer = '';
              let reply = '';
              let sseError = '';
              let detectedMood = '';

              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';
                for (const line of lines) {
                  if (!line.startsWith('data:')) continue;
                  const payload = line.slice(5).trim();
                  if (!payload || payload === '[DONE]') continue;
                  try {
                    const evt = JSON.parse(payload) as {
                      type?: string;
                      text?: string;
                      error?: string;
                      mood?: string;
                    };
                    if ((evt.type === 'delta' || evt.type === 'text') && evt.text) {
                      if (!reply) {
                        clearThinkingFiller();
                        setToolStatus(null);
                        clearCaptionTimer();
                        setUserTranscript('');
                        setCaptionRole('assistant');
                      }
                      reply += evt.text;
                      setAssistantTranscript(reply);
                    } else if (evt.type === 'meta' && typeof evt.mood === 'string') {
                      detectedMood = evt.mood;
                    } else if (evt.type === 'error' && evt.error) {
                      sseError = evt.error;
                    }
                  } catch {
                    // Ignore partial SSE chunk
                  }
                }
              }

              if (ctrl.signal.aborted) return;
              if (!reply.trim()) {
                throw new Error(sseError || 'NEXORA AI could not respond right now.');
              }
              fallbackHistoryRef.current = [
                ...fallbackHistoryRef.current.slice(-8),
                { role: 'user', content: spoken },
                { role: 'assistant', content: reply.trim() },
              ];
              await speakFallbackReply(reply.trim(), detectedMood);
              if (!cancelled && fallbackActiveRef.current && !ctrl.signal.aborted) {
                setLiveState(mutedRef.current ? 'muted' : 'listening');
                scheduleCaptionClear(1400);
              }
            } catch (err) {
              if (!cancelled && !ctrl.signal.aborted) {
                clearThinkingFiller();
                setToolStatus(null);
                setErrorMessage(
                  err instanceof Error
                    ? err.message
                    : 'NEXORA AI voice response is unavailable right now.',
                );
                setLiveState('error');
                fallbackActiveRef.current = false;
              }
            } finally {
              if (fallbackAbortRef.current === ctrl) {
                fallbackBusyRef.current = false;
                clearThinkingFiller();
              }
            }
          })();
        };

        fallbackSubmitRef.current = submitFallbackTurn;

        const launchRec = () => {
          if (cancelled || !fallbackActiveRef.current || !micHardwareOnRef.current) return;
          try {
            const rec = new Ctor();
            rec.continuous = true;
            rec.interimResults = true;
            rec.lang = typeof navigator !== 'undefined' && /^te/i.test(navigator.language || '') ? 'te-IN' : 'en-IN';
            fallbackRecRef.current = rec;

            rec.onresult = (ev) => {
              if (cancelled || mutedRef.current) return;
              let interim = '';
              let finalChunk = '';
              for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
                const res = ev.results[i];
                const txt = res[0]?.transcript || '';
                if (res.isFinal) finalChunk += txt;
                else interim += txt;
              }
              const heard = (finalChunk || interim).trim();
              if (!heard) return;

              // Echo-resistant barge-in: ignore NEXORA's own speaker output, interrupt on real user speech
              if (fallbackSpeakingRef.current) {
                const spokenNow = assistantTranscriptRef.current.toLowerCase();
                const heardLower = heard.toLowerCase();
                const likelyEcho =
                  Date.now() - lastPlaybackStartRef.current < 500 ||
                  heard.length < 4 ||
                  (spokenNow.length > 0 && spokenNow.includes(heardLower));
                if (!likelyEcho && finalChunk.trim()) {
                  stopAllOutputAudio();
                  fallbackAbortRef.current?.abort();
                  fallbackBusyRef.current = false;
                  setLiveState('listening');
                } else {
                  return;
                }
              }

              if (finalChunk.trim()) {
                submitFallbackTurn(finalChunk.trim());
                return;
              }

              // Fast turn-taking: submit interim speech after a brief 1.15s pause if browser hasn't finalized
              fallbackPendingTextRef.current = interim.trim();
              clearCaptionTimer();
              setAssistantTranscript('');
              setUserTranscript(fallbackPendingTextRef.current);
              setCaptionRole('user');
              if (fallbackInterimTimerRef.current) {
                clearTimeout(fallbackInterimTimerRef.current);
              }
              fallbackInterimTimerRef.current = setTimeout(() => {
                if (fallbackPendingTextRef.current.trim()) {
                  submitFallbackTurn(fallbackPendingTextRef.current);
                }
              }, 1150);
            };

            rec.onerror = (ev) => {
              if (cancelled || !fallbackActiveRef.current) return;
              if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
                setErrorMessage('Microphone permission was denied. Allow microphone access to speak with NEXORA AI.');
                setLiveState('error');
                fallbackActiveRef.current = false;
              }
            };

            rec.onend = () => {
              if (cancelled || !fallbackActiveRef.current) return;
              fallbackRestartTimerRef.current = setTimeout(launchRec, 180);
            };

            rec.start();
          } catch {
            if (!cancelled && fallbackActiveRef.current) {
              fallbackRestartTimerRef.current = setTimeout(launchRec, 400);
            }
          }
        };

        launchRec();
      };

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/api/live?voice=${encodeURIComponent(voiceName)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      let receivedTerminalError = false;
      let everReachedListening = false;

      ws.onmessage = (event) => {
        if (cancelled || fallbackActiveRef.current) return;
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            state?: LiveConnectionState;
            data?: string;
            text?: string;
            label?: string;
            error?: string;
          };
          if (msg.type === 'status' && msg.state) {
            if (msg.state === 'listening') {
              everReachedListening = true;
              clearThinkingFiller();
              fillerSpokenRef.current = false;
              scheduleListeningAfterPlayback();
            } else if (msg.state === 'thinking') {
              setLiveState('thinking');
              scheduleThinkingFiller();
            } else {
              setLiveState(msg.state);
            }
            if (msg.state === 'listening' || msg.state === 'ended' || msg.state === 'error') {
              setToolStatus(null);
            }
          } else if (msg.type === 'toolStatus') {
            setToolStatus(msg.label ? msg.label : null);
          } else if (msg.type === 'audio' && msg.data) {
            clearThinkingFiller();
            if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
              try {
                window.speechSynthesis.cancel();
              } catch {
                // Ignore
              }
            }
            if (!playback.isPlaying()) {
              lastPlaybackStartRef.current = Date.now();
            }
            const rms = playback.enqueue(msg.data);
            audioLevelRef.current = Math.min(1, rms * 3.8);
            setToolStatus(null);
            setLiveState('speaking');
          } else if (msg.type === 'interrupted') {
            stopAllOutputAudio();
            setToolStatus(null);
            fillerSpokenRef.current = false;
            turnFinishedRef.current = true;
            clearCaptions();
            setLiveState(mutedRef.current ? 'muted' : 'listening');
          } else if (msg.type === 'turnComplete') {
            clearThinkingFiller();
            fillerSpokenRef.current = false;
            turnFinishedRef.current = true;
            setToolStatus(null);
            scheduleListeningAfterPlayback();
          } else if (msg.type === 'inputTranscript' && msg.text) {
            const incoming = msg.text;
            clearCaptionTimer();
            setAssistantTranscript('');
            setCaptionRole('user');
            if (turnFinishedRef.current) {
              turnFinishedRef.current = false;
              fillerSpokenRef.current = false;
              setUserTranscript(incoming);
            } else {
              setUserTranscript((prev) => appendTranscriptChunk(prev, incoming));
            }
            setLiveState('thinking');
            scheduleThinkingFiller(incoming);
          } else if (msg.type === 'outputTranscript' && msg.text) {
            clearThinkingFiller();
            clearCaptionTimer();
            const incoming = msg.text;
            // Immediately remove user's spoken text and replace with NEXORA's reply in the same slot
            setUserTranscript('');
            setCaptionRole('assistant');
            if (turnFinishedRef.current) {
              turnFinishedRef.current = false;
              setAssistantTranscript(incoming);
            } else {
              setAssistantTranscript((prev) => appendTranscriptChunk(prev, incoming));
            }
          } else if (msg.type === 'error') {
            receivedTerminalError = true;
            setToolStatus(null);
            const reason = msg.error || 'Real-time voice connection could not be established.';
            startVoiceTurnFallback(reason);
          }
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onerror = () => {
        if (cancelled || receivedTerminalError || fallbackActiveRef.current) return;
        receivedTerminalError = true;
        startVoiceTurnFallback('Unable to connect to NEXORA AI live voice service.');
      };

      ws.onclose = () => {
        if (cancelled || receivedTerminalError || fallbackActiveRef.current) return;
        if (!everReachedListening) {
          startVoiceTurnFallback('Live voice session closed before connecting.');
          return;
        }
        setLiveState((prev) => (prev === 'error' ? 'error' : 'ended'));
      };

      // Request real microphone access for two-way live audio (reuses single MediaStream)
      try {
        const stream = await requestMicrophoneStream();
        if (cancelled || !micHardwareOnRef.current) {
          stopMediaStream(stream);
          return;
        }
        mediaStreamRef.current = stream;
        setMicStreamReady(true);

        let inputCtx: AudioContext;
        try {
          inputCtx = new AudioContext({ sampleRate: 16000 });
        } catch {
          inputCtx = new AudioContext();
        }
        inputCtxRef.current = inputCtx;
        if (inputCtx.state === 'suspended') {
          void inputCtx.resume().catch(() => {});
        }
        const source = inputCtx.createMediaStreamSource(stream);
        sourceNodeRef.current = source;
        const processor = inputCtx.createScriptProcessor(2048, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (ev) => {
          if (cancelled || !micHardwareOnRef.current || mutedRef.current || fallbackActiveRef.current) return;
          if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
          const samples = ev.inputBuffer.getChannelData(0);
          const { base64, rms } = downsampleFloat32ToPcm16Base64(samples, inputCtx.sampleRate, 16000);

          // Echo-resistant barge-in: ignore speakerphone echo so NEXORA never cuts off its own voice
          if (
            playback.isPlaying() &&
            Date.now() - lastPlaybackStartRef.current > 450 &&
            rms > 0.16
          ) {
            bargeInFramesRef.current += 1;
            if (bargeInFramesRef.current >= 4) {
              bargeInFramesRef.current = 0;
              stopAllOutputAudio();
              setToolStatus(null);
              fillerSpokenRef.current = false;
              setLiveState('listening');
            }
          } else {
            bargeInFramesRef.current = 0;
          }

          audioLevelRef.current = Math.max(audioLevelRef.current * 0.72, Math.min(1, rms * 4.5));
          wsRef.current.send(JSON.stringify({ type: 'audio', data: base64 }));
        };

        source.connect(processor);
        processor.connect(inputCtx.destination);
      } catch (err) {
        if (cancelled) return;
        setMicStreamReady(false);
        const msg = mapMediaError(err, 'microphone');
        setErrorMessage(msg);
        setLiveState('error');
        teardownSession();
      }
    };

    void start();

    return () => {
      cancelled = true;
      fallbackSubmitRef.current = null;
      teardownSession();
    };
  }, [open, phase, callActive, voiceName, sessionAttempt, supabaseAccessToken, clearCaptions, clearCaptionTimer, scheduleCaptionClear, teardownSession]);

  if (!open) return null;

  const handleOpenSettingsFromLive = () => {
    teardownSession();
    setControlNotice(null);
    setErrorMessage(null);
    setPhase('settings');
  };

  if (phase === 'settings') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Live voice settings"
        data-testid="live-voice-settings-view"
        className="fixed inset-0 z-50 flex flex-col justify-between overflow-hidden bg-[#1D1015] pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]"
        style={{
          background:
            'radial-gradient(65% 50% at 50% 35%, rgba(166, 76, 97, 0.2) 0%, rgba(66, 27, 41, 0.42) 48%, #1D1015 86%)',
        }}
      >
        {/* Top bar */}
        <div className="relative z-10 flex items-center justify-between border-b border-[#D28B96]/18 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <NexoraBrandMark size={22} />
            <div>
              <h2
                className="text-xs font-semibold tracking-[0.18em] text-[#F1DDE0]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                VOICE SETTINGS
              </h2>
              <p className="text-[11px] text-[#D28B96]/85">
                Choose your voice, speed, and language
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Live voice settings"
            className="nexora-glass-pill inline-flex h-9 w-9 items-center justify-center rounded-full text-[#D28B96] hover:text-[#F1DDE0] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Scrollable Voice Settings Body */}
        <div className="nexora-scroll relative z-10 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="mx-auto w-full max-w-md">
            <VoiceSettingsPanel
              supabaseAccessToken={supabaseAccessToken}
              isFirebaseSignedIn={isFirebaseSignedIn}
              onVoiceChange={onVoiceChange}
            />
          </div>
        </div>

        {/* Bottom Action Dock */}
        <div className="relative z-10 border-t border-[#D28B96]/18 px-4 pt-3 pb-1 sm:px-6">
          <div className="mx-auto flex w-full max-w-md items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-[46px] items-center justify-center rounded-full border border-[#D28B96]/35 bg-[#421B29]/75 px-5 text-sm font-medium text-[#F1DDE0] hover:bg-[#702B40]/65 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => {
                setSessionAttempt((n) => n + 1);
                setPhase('live');
              }}
              data-testid="start-live-voice-btn"
              className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-full border border-[#F1DDE0]/30 bg-[#A64C61] px-5 text-sm font-semibold text-white shadow-[0_0_24px_rgba(166,76,97,0.45),inset_0_1px_0_rgba(255,255,255,0.24)] transition-[transform,filter] hover:brightness-110 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F1DDE0]"
            >
              <Mic className="h-4.5 w-4.5" strokeWidth={2.1} />
              <span>Resume Live Voice</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const activateBackCamera = async () => {
    setSwitchingCamera(true);
    try {
      stopAllCameras();
      const inventory = await enumerateCameraInventory();
      const backDevice = inventory.devices.find((d) => d.facing === 'back');
      const stream = await requestCameraStream('back', backDevice?.deviceId, true);
      const videoTrack = stream.getVideoTracks()[0];
      if (!videoTrack) {
        stopMediaStream(stream);
        showControlNotice('No back camera video feed was detected.');
        return;
      }
      // Double-check reported track facingMode so front camera never opens by mistake
      const reportedFacing = videoTrack.getSettings?.().facingMode;
      if (reportedFacing === 'user') {
        stopMediaStream(stream);
        showControlNotice('Back camera is not available on this device.');
        return;
      }
      videoTrack.onended = () => {
        backCameraStreamRef.current = null;
        setCameraMode('off');
      };
      backCameraStreamRef.current = stream;
      setCameraMode('back');
      setControlNotice(null);
    } catch {
      showControlNotice('Back camera is not available or permission was denied.');
      setCameraMode('off');
    } finally {
      setSwitchingCamera(false);
    }
  };

  const toggleCamera = async () => {
    if (cameraOn) {
      stopAllCameras();
      return;
    }
    await activateBackCamera();
  };

  const toggleScreenShare = async () => {
    if (screenOn) {
      stopScreenStream();
      return;
    }

    // Native Android APK MediaProjection path
    const nativeBridge = getNativeAndroidScreenBridge();
    if (nativeBridge) {
      try {
        nativeBridge.startScreenShare?.();
        setControlNotice(null);
      } catch {
        showControlNotice('Unable to launch Android MediaProjection screen sharing.');
      }
      return;
    }

    if (!capabilities.hasGetDisplayMedia) {
      showControlNotice(
        capabilities.screenShareLimitationNote ||
          'Screen sharing is not supported in this browser.',
      );
      return;
    }

    try {
      const { stream, hasAudioTrack } = await requestScreenShareStream();
      const videoTrack = stream.getVideoTracks()[0];
      if (!videoTrack) {
        stopMediaStream(stream);
        showControlNotice('No screen video track was returned.');
        return;
      }
      videoTrack.onended = () => {
        stopScreenStream();
      };
      screenStreamRef.current = stream;
      setScreenAudioShared(hasAudioTrack);
      setScreenOn(true);
      setControlNotice(null);
    } catch (err) {
      showControlNotice(mapMediaError(err, 'screen'));
    }
  };

  const toggleMute = () => {
    if (!micHardwareOn) {
      handleStartCall();
      return;
    }
    try {
      playbackRef.current?.ensureContext();
    } catch {
      // Ignore
    }
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      // Reflect real mute state on underlying MediaStreamTrack
      if (mediaStreamRef.current) {
        for (const t of mediaStreamRef.current.getAudioTracks()) {
          t.enabled = !next;
        }
      }
      if (next) {
        audioLevelRef.current = 0;
        if (fallbackInterimTimerRef.current) {
          clearTimeout(fallbackInterimTimerRef.current);
          fallbackInterimTimerRef.current = null;
        }
        if (thinkingFillerTimerRef.current) {
          clearTimeout(thinkingFillerTimerRef.current);
          thinkingFillerTimerRef.current = null;
        }
        fallbackPendingTextRef.current = '';
        if (liveState === 'listening' || liveState === 'speaking') {
          setLiveState('muted');
        }
      } else if (liveState === 'muted') {
        setLiveState('listening');
      }
      return next;
    });
  };

  const handleStartCall = () => {
    setErrorMessage(null);
    setControlNotice(null);
    clearCaptions();
    setCallSeconds(0);
    setMicHardwareOn(true);
    micHardwareOnRef.current = true;
    setMuted(false);
    mutedRef.current = false;
    setCallActive(true);
    setSessionAttempt((n) => n + 1);
  };

  const handleEndCall = () => {
    setCallActive(false);
    teardownSession();
    clearCaptions();
    setLiveState('ended');
    onClose();
  };

  const handleCloseModal = () => {
    setCallActive(false);
    teardownSession();
    clearCaptions();
    onClose();
  };

  // Real active microphone status: NEVER fake active when muted, OFF, or no live track
  const realMicActive =
    callActive &&
    micHardwareOn &&
    !muted &&
    (micStreamReady || fallbackActiveRef.current) &&
    liveState !== 'error' &&
    liveState !== 'ended' &&
    liveState !== 'idle';

  const activeCaptionText =
    captionRole === 'assistant'
      ? assistantTranscript.trim()
      : captionRole === 'user'
        ? userTranscript.trim()
        : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="NEXORA AI Live Control Panel"
      data-live-state={liveState}
      className="fixed inset-0 z-50 flex flex-col justify-between overflow-hidden bg-[#1D1015] pt-[max(0.9rem,env(safe-area-inset-top))] pb-[max(0.95rem,env(safe-area-inset-bottom))]"
      style={{
        background:
          'radial-gradient(65% 50% at 50% 42%, rgba(166, 76, 97, 0.24) 0%, rgba(66, 27, 41, 0.44) 48%, #1D1015 86%)',
      }}
    >
      {/* Top Bar: Clean spacer | Brand | Settings & Close (mic & recording status run silently in background) */}
      <div className="relative z-10 flex items-center justify-between gap-2 px-3 py-1.5 sm:px-6">
        <div className="h-9 w-9 sm:w-20" aria-hidden="true" />

        <div className="hidden items-center gap-2 sm:flex">
          <NexoraBrandMark size={20} />
          <span
            className="text-xs font-semibold tracking-[0.22em] text-[#F1DDE0]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            NEXORA LIVE
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleOpenSettingsFromLive}
            aria-label="Open voice settings"
            data-testid="live-voice-settings-btn"
            title="Settings"
            className="nexora-glass-pill inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-[#D28B96]/30 bg-[#421B29]/75 px-3 text-xs font-medium text-[#F1DDE0] hover:border-[#D28B96]/65 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#D28B96]" />
            <span className="hidden sm:inline">Settings</span>
          </button>
          <button
            type="button"
            onClick={handleCloseModal}
            aria-label="Close Live Control Panel"
            title="Close"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#D28B96]/30 bg-[#421B29]/75 text-[#D28B96] hover:border-[#D28B96]/65 hover:text-[#F1DDE0] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Live Back Camera & Screen-Share Floating Previews */}
      {(cameraOn || screenOn) && (
        <div className="pointer-events-none fixed right-3 top-[max(4rem,calc(env(safe-area-inset-top)+3rem))] z-20 flex flex-col items-end gap-2 sm:right-6">
          {cameraMode === 'back' && (
            <div className="pointer-events-auto relative h-28 w-24 overflow-hidden rounded-2xl border border-[#D28B96]/50 bg-[#421B29]/85 shadow-[0_10px_28px_rgba(0,0,0,0.55),0_0_16px_rgba(166,76,97,0.2)] backdrop-blur-md sm:h-36 sm:w-28">
              <video
                ref={backVideoRef}
                muted
                playsInline
                autoPlay
                className="h-full w-full object-cover"
              />
              <span className="absolute bottom-1.5 left-1.5 rounded-full bg-[#1D1015]/80 px-2 py-0.5 text-[9.5px] font-medium text-[#F1DDE0]">
                Back Cam
              </span>
              <button
                type="button"
                onClick={stopAllCameras}
                aria-label="Close back camera preview"
                className="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#1D1015]/80 text-[#F1DDE0] hover:bg-[#A64C61] transition-colors"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {screenOn && (
            <div className="pointer-events-auto relative h-24 w-36 overflow-hidden rounded-2xl border border-[#D28B96]/50 bg-[#421B29]/85 shadow-[0_10px_28px_rgba(0,0,0,0.55),0_0_16px_rgba(166,76,97,0.22)] backdrop-blur-md sm:h-28 sm:w-44">
              {nativeScreenPreview ? (
                <img
                  src={nativeScreenPreview}
                  alt="Android shared screen preview"
                  className="h-full w-full object-contain bg-[#1D1015]"
                />
              ) : (
                <video
                  ref={screenVideoRef}
                  muted
                  playsInline
                  autoPlay
                  className="h-full w-full object-contain bg-[#1D1015]"
                />
              )}
              <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-[#1D1015]/80 px-2 py-0.5 text-[9.5px] font-medium text-[#F1DDE0]">
                <span>{nativeScreenPreview ? 'Android Screen' : 'Screen'}</span>
                {screenAudioShared && <Volume2 className="h-2.5 w-2.5 text-[#D28B96]" />}
              </span>
              <button
                type="button"
                onClick={stopScreenStream}
                aria-label="Stop screen share preview"
                className="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#1D1015]/80 text-[#F1DDE0] hover:bg-[#A64C61] transition-colors"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Center 3D Energy Orb & Single-Slot Auto-Replacing Live Caption */}
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-4">
        <div className="flex h-[240px] w-full max-w-[440px] shrink-0 items-center justify-center sm:h-[340px]">
          <LiveOrbCanvas state={liveState} audioLevelRef={audioLevelRef} />
        </div>

        <div className="mt-2 flex h-[92px] w-full max-w-lg shrink-0 flex-col items-center justify-start overflow-hidden px-2 text-center">
          <p
            data-testid="live-status-label"
            className="text-xs font-semibold tracking-[0.16em] uppercase text-[#D28B96] sm:text-sm"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {!micHardwareOn && callActive ? 'Microphone Off' : STATUS_LABELS[liveState]}
          </p>

          {errorMessage ? (
            <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[#F1DDE0]/85">{errorMessage}</p>
          ) : toolStatus ? (
            <p className="mt-2 line-clamp-1 text-xs font-medium text-[#D28B96]">{toolStatus}</p>
          ) : activeCaptionText ? (
            <div
              key={captionRole || 'caption'}
              data-testid={captionRole === 'assistant' ? 'live-assistant-transcript' : 'live-user-transcript'}
              className={`mt-2 w-full rounded-2xl border px-4 py-2 text-center backdrop-blur-md transition-opacity duration-200 ${
                captionRole === 'assistant'
                  ? 'border-[#A64C61]/55 bg-[#421B29]/82 text-[#F1DDE0]'
                  : 'border-[#D28B96]/30 bg-[#1D1015]/68 text-[#F1DDE0]/95'
              }`}
            >
              <p className="line-clamp-2 text-sm leading-snug">{activeCaptionText}</p>
            </div>
          ) : null}
        </div>
      </div>

      {/* Bottom Minimal 4-Button Dock: Mic, Back Cam, Screen/Stop, End/Start */}
      <div className="relative z-10 flex w-full shrink-0 flex-col items-center gap-2.5 px-3 sm:px-6">
        {controlNotice && (
          <div
            role="status"
            aria-live="polite"
            className="flex max-w-[420px] items-center gap-2 rounded-2xl border border-[#D28B96]/45 bg-[#421B29]/92 px-3.5 py-2 text-center text-xs text-[#F1DDE0] shadow-[0_8px_24px_rgba(0,0,0,0.45)] backdrop-blur-md"
          >
            <span className="leading-snug">{controlNotice}</span>
            <button
              type="button"
              onClick={() => setControlNotice(null)}
              aria-label="Dismiss notice"
              className="shrink-0 rounded-full p-0.5 text-[#D28B96] hover:text-[#F1DDE0] transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div
          role="toolbar"
          aria-label="Live control panel"
          className="flex w-full max-w-[390px] items-center justify-between gap-2 rounded-full border border-[#D28B96]/32 bg-[#1D1015]/68 p-1.5 shadow-[0_14px_40px_rgba(0,0,0,0.56),0_0_32px_rgba(166,76,97,0.16),inset_0_1px_0_rgba(241,221,224,0.16)] backdrop-blur-xl sm:gap-2.5 sm:p-2"
        >
          {/* 1. Microphone */}
          <button
            type="button"
            onClick={toggleMute}
            aria-label={!micHardwareOn ? 'Turn microphone on' : muted ? 'Unmute microphone' : 'Mute microphone'}
            aria-pressed={realMicActive}
            title={!micHardwareOn ? 'Turn microphone on' : muted ? 'Unmute' : 'Mute'}
            className={`relative inline-flex h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full border transition-[transform,background-color,border-color,box-shadow] duration-200 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] sm:h-[60px] ${
              realMicActive
                ? 'border-[#D28B96]/75 bg-[#702B40] text-[#F1DDE0] shadow-[0_0_22px_rgba(166,76,97,0.44),inset_0_1px_0_rgba(241,221,224,0.24)]'
                : 'border-[#D28B96]/30 bg-[#421B29]/90 text-[#D28B96] hover:border-[#D28B96]/60 hover:bg-[#702B40]/65'
            }`}
          >
            {realMicActive ? (
              <Mic className="h-[19px] w-[19px] sm:h-5 sm:w-5" strokeWidth={2} />
            ) : (
              <MicOff className="h-[19px] w-[19px] text-[#D28B96] sm:h-5 sm:w-5" strokeWidth={2} />
            )}
            <span className="text-[10px] font-medium leading-none tracking-wide text-[#F1DDE0]/90">
              {!micHardwareOn ? 'Mic Off' : muted ? 'Muted' : 'Mic'}
            </span>
          </button>

          {/* 2. Back Camera ONLY */}
          <button
            type="button"
            onClick={() => void toggleCamera()}
            disabled={switchingCamera}
            aria-label={cameraOn ? 'Turn back camera off' : 'Turn back camera on'}
            aria-pressed={cameraOn}
            data-testid="live-back-cam-btn"
            title={cameraOn ? 'Turn back camera off' : 'Turn back camera on'}
            className={`relative inline-flex h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full border transition-[transform,background-color,border-color,box-shadow] duration-200 active:scale-[0.94] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] sm:h-[60px] ${
              cameraOn
                ? 'border-[#D28B96]/75 bg-[#702B40] text-[#F1DDE0] shadow-[0_0_22px_rgba(166,76,97,0.44),inset_0_1px_0_rgba(241,221,224,0.24)]'
                : 'border-[#D28B96]/30 bg-[#421B29]/90 text-[#F1DDE0] hover:border-[#D28B96]/60 hover:bg-[#702B40]/65'
            }`}
          >
            {cameraOn ? (
              <Video className="h-[19px] w-[19px] sm:h-5 sm:w-5" strokeWidth={2} />
            ) : (
              <VideoOff className="h-[19px] w-[19px] text-[#D28B96] sm:h-5 sm:w-5" strokeWidth={2} />
            )}
            <span className="text-[10px] font-medium leading-none tracking-wide text-[#F1DDE0]/90">
              Back Cam
            </span>
          </button>

          {/* 3. Screen Share / Stop */}
          <button
            type="button"
            onClick={() => void toggleScreenShare()}
            aria-label={screenOn ? 'Stop screen sharing' : 'Share screen'}
            aria-pressed={screenOn}
            title={screenOn ? 'Stop screen sharing' : 'Share screen'}
            className={`relative inline-flex h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full border transition-[transform,background-color,border-color,box-shadow] duration-200 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] sm:h-[60px] ${
              screenOn
                ? 'border-[#D28B96]/75 bg-[#702B40] text-[#F1DDE0] shadow-[0_0_22px_rgba(166,76,97,0.44),inset_0_1px_0_rgba(241,221,224,0.24)]'
                : 'border-[#D28B96]/30 bg-[#421B29]/90 text-[#F1DDE0] hover:border-[#D28B96]/60 hover:bg-[#702B40]/65'
            }`}
          >
            {screenOn ? (
              <MonitorOff className="h-[19px] w-[19px] sm:h-5 sm:w-5" strokeWidth={2} />
            ) : (
              <MonitorUp className="h-[19px] w-[19px] text-[#D28B96] sm:h-5 sm:w-5" strokeWidth={2} />
            )}
            <span className="text-[10px] font-medium leading-none tracking-wide text-[#F1DDE0]/90">
              {screenOn ? 'Stop' : 'Screen'}
            </span>
          </button>

          {/* 4. End Call (immediately closes Live and returns to Home Page) */}
          <button
            type="button"
            onClick={handleEndCall}
            aria-label="End call"
            data-testid="live-end-call-btn"
            title="End Call"
            className="inline-flex h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full border border-[#F1DDE0]/30 bg-[#A64C61] text-white shadow-[0_0_26px_rgba(166,76,97,0.56),inset_0_1px_0_rgba(255,255,255,0.26)] transition-[transform,filter,box-shadow] duration-200 hover:brightness-110 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F1DDE0] sm:h-[60px]"
          >
            <PhoneOff className="h-[19px] w-[19px] text-white sm:h-5 sm:w-5" strokeWidth={2.1} />
            <span className="text-[10px] font-semibold leading-none tracking-wide text-white/95">
              End
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
