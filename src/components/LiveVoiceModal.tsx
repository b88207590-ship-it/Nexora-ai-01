import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  RotateCcw,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { float32ToPcm16Base64, PcmPlaybackQueue } from '../lib/audio';
import type { LiveConnectionState, VoiceName } from '../types';
import { LiveOrbCanvas } from './LiveOrbCanvas';
import { NexoraBrandMark } from './NexoraBrandMark';

interface LiveVoiceModalProps {
  open: boolean;
  voiceName: VoiceName;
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
const FRAME_MAX_WIDTH = 640;
const NOTICE_AUTO_HIDE_MS = 5000;

function captureVideoFrameBase64(
  video: HTMLVideoElement | null,
  canvas: HTMLCanvasElement,
): string | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }
  const scale = Math.min(1, FRAME_MAX_WIDTH / video.videoWidth);
  const targetWidth = Math.max(1, Math.round(video.videoWidth * scale));
  const targetHeight = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, targetWidth, targetHeight);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.62);
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : null;
}

export function LiveVoiceModal({ open, voiceName, onClose }: LiveVoiceModalProps) {
  const [liveState, setLiveState] = useState<LiveConnectionState>('connecting');
  const [muted, setMuted] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [controlNotice, setControlNotice] = useState<string | null>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);

  const audioLevelRef = useRef(0);
  const mutedRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const frameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playbackRef = useRef<PcmPlaybackQueue | null>(null);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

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

  const stopCameraStream = useCallback(() => {
    if (cameraStreamRef.current) {
      for (const track of cameraStreamRef.current.getTracks()) {
        track.onended = null;
        track.stop();
      }
      cameraStreamRef.current = null;
    }
    if (cameraVideoRef.current) {
      cameraVideoRef.current.srcObject = null;
    }
    setCameraOn(false);
  }, []);

  const stopScreenStream = useCallback(() => {
    if (screenStreamRef.current) {
      for (const track of screenStreamRef.current.getTracks()) {
        track.onended = null;
        track.stop();
      }
      screenStreamRef.current = null;
    }
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = null;
    }
    setScreenOn(false);
  }, []);

  const teardownSession = useCallback(() => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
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

    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (inputCtxRef.current && inputCtxRef.current.state !== 'closed') {
      void inputCtxRef.current.close();
    }
    inputCtxRef.current = null;

    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }

    stopCameraStream();
    stopScreenStream();

    playbackRef.current?.dispose();
    playbackRef.current = null;
    audioLevelRef.current = 0;
  }, [stopCameraStream, stopScreenStream]);

  // Attach active MediaStreams to preview video elements once rendered
  useEffect(() => {
    if (cameraOn && cameraVideoRef.current && cameraStreamRef.current) {
      cameraVideoRef.current.srcObject = cameraStreamRef.current;
      void cameraVideoRef.current.play().catch(() => {});
    }
  }, [cameraOn]);

  useEffect(() => {
    if (screenOn && screenVideoRef.current && screenStreamRef.current) {
      screenVideoRef.current.srcObject = screenStreamRef.current;
      void screenVideoRef.current.play().catch(() => {});
    }
  }, [screenOn]);

  // Periodically send live camera or screen-share JPEG frames when active
  useEffect(() => {
    if (frameIntervalRef.current) {
      clearInterval(frameIntervalRef.current);
      frameIntervalRef.current = null;
    }
    if (!open || (!cameraOn && !screenOn)) return;

    if (!frameCanvasRef.current) {
      frameCanvasRef.current = document.createElement('canvas');
    }

    frameIntervalRef.current = setInterval(() => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const sourceVideo = screenOn ? screenVideoRef.current : cameraVideoRef.current;
      const canvas = frameCanvasRef.current;
      if (!canvas) return;
      const base64 = captureVideoFrameBase64(sourceVideo, canvas);
      if (base64) {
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
  }, [open, cameraOn, screenOn]);

  useEffect(() => {
    if (!open) {
      teardownSession();
      setControlNotice(null);
      return;
    }

    let cancelled = false;
    setLiveState('connecting');
    setErrorMessage(null);
    setControlNotice(null);
    setTranscript('');
    setMuted(false);
    mutedRef.current = false;

    const start = async () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/api/live?voice=${encodeURIComponent(voiceName)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      const playback = new PcmPlaybackQueue();
      playbackRef.current = playback;

      let receivedTerminalError = false;

      ws.onmessage = (event) => {
        if (cancelled) return;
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
            if (msg.state === 'listening' && mutedRef.current) {
              setLiveState('muted');
            } else {
              setLiveState(msg.state);
            }
            if (msg.state === 'listening' || msg.state === 'ended' || msg.state === 'error') {
              setToolStatus(null);
            }
          } else if (msg.type === 'toolStatus') {
            setToolStatus(msg.label ? msg.label : null);
          } else if (msg.type === 'audio' && msg.data) {
            const rms = playback.enqueue(msg.data);
            audioLevelRef.current = Math.min(1, rms * 3.8);
            setToolStatus(null);
            setLiveState('speaking');
          } else if (msg.type === 'interrupted') {
            playback.stopAll();
            setToolStatus(null);
            setLiveState(mutedRef.current ? 'muted' : 'listening');
          } else if (msg.type === 'inputTranscript' && msg.text) {
            setTranscript(msg.text);
            setLiveState('thinking');
          } else if (msg.type === 'outputTranscript' && msg.text) {
            setTranscript(msg.text);
          } else if (msg.type === 'error') {
            receivedTerminalError = true;
            setToolStatus(null);
            setErrorMessage(msg.error || 'Real-time voice connection could not be established.');
            setLiveState('error');
          }
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onerror = () => {
        if (cancelled || receivedTerminalError) return;
        receivedTerminalError = true;
        setErrorMessage('Unable to connect to NEXORA AI live voice service.');
        setLiveState('error');
      };

      ws.onclose = () => {
        if (cancelled || receivedTerminalError) return;
        setLiveState((prev) => (prev === 'error' ? 'error' : 'ended'));
      };

      // Request real microphone access for two-way live audio
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('Microphone access is not available in this browser.');
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        mediaStreamRef.current = stream;

        const inputCtx = new AudioContext({ sampleRate: 16000 });
        inputCtxRef.current = inputCtx;
        if (inputCtx.state === 'suspended') {
          void inputCtx.resume().catch(() => {});
        }
        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (ev) => {
          if (cancelled || mutedRef.current) return;
          if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
          const samples = ev.inputBuffer.getChannelData(0);
          const { base64, rms } = float32ToPcm16Base64(samples);
          // Smoothly drive orb reactivity from real microphone amplitude
          audioLevelRef.current = Math.max(audioLevelRef.current * 0.72, Math.min(1, rms * 4.5));
          wsRef.current.send(JSON.stringify({ type: 'audio', data: base64 }));
        };

        source.connect(processor);
        processor.connect(inputCtx.destination);
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof DOMException ? err.name : '';
        const msg =
          name === 'NotAllowedError'
            ? 'Microphone permission was denied. Allow microphone access to speak with NEXORA AI.'
            : name === 'NotFoundError'
              ? 'No microphone was detected on this device. Connect a microphone to start a live voice session.'
              : err instanceof Error
                ? err.message
                : 'Could not access your microphone.';
        setErrorMessage(msg);
        setLiveState('error');
        teardownSession();
      }
    };

    void start();

    return () => {
      cancelled = true;
      teardownSession();
    };
  }, [open, voiceName, sessionAttempt, teardownSession]);

  if (!open) return null;

  const toggleCamera = async () => {
    if (cameraOn) {
      stopCameraStream();
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showControlNotice('Camera is not supported on this browser or device.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });

      const videoTrack = stream.getVideoTracks()[0];
      if (!videoTrack) {
        stream.getTracks().forEach((t) => t.stop());
        showControlNotice('No camera video feed was detected.');
        return;
      }

      videoTrack.onended = () => {
        stopCameraStream();
      };

      cameraStreamRef.current = stream;
      setCameraOn(true);
      setControlNotice(null);
    } catch (err) {
      const name = err instanceof DOMException ? err.name : err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        showControlNotice('Camera permission was denied. Allow camera access to enable video.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        showControlNotice('No camera was detected on this device.');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        showControlNotice('Camera is currently in use by another app.');
      } else {
        showControlNotice('Could not start the camera. Please try again.');
      }
    }
  };

  const toggleScreenShare = async () => {
    if (screenOn) {
      stopScreenStream();
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      showControlNotice('Screen sharing is not supported on this browser or device.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 5, max: 15 },
        },
        audio: false,
      });

      const videoTrack = stream.getVideoTracks()[0];
      if (!videoTrack) {
        stream.getTracks().forEach((t) => t.stop());
        showControlNotice('No screen video track was returned.');
        return;
      }

      videoTrack.onended = () => {
        stopScreenStream();
      };

      screenStreamRef.current = stream;
      setScreenOn(true);
      setControlNotice(null);
    } catch (err) {
      const name = err instanceof DOMException ? err.name : err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        showControlNotice('Screen sharing was cancelled or permission was denied.');
      } else if (name === 'NotSupportedError' || name === 'TypeError') {
        showControlNotice('Screen sharing is not supported on this device.');
      } else {
        showControlNotice('Unable to start screen sharing. Please try again.');
      }
    }
  };

  const toggleMute = () => {
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      if (next) {
        audioLevelRef.current = 0;
        if (liveState === 'listening' || liveState === 'speaking') {
          setLiveState('muted');
        }
      } else if (liveState === 'muted') {
        setLiveState('listening');
      }
      return next;
    });
  };

  const handleEnd = () => {
    teardownSession();
    onClose();
  };

  const micActive = !muted && liveState !== 'error' && liveState !== 'ended';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="NEXORA AI Live voice mode"
      data-live-state={liveState}
      className="fixed inset-0 z-50 flex flex-col justify-between overflow-hidden bg-[#1D1015] pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      style={{
        background:
          'radial-gradient(65% 50% at 50% 45%, rgba(166, 76, 97, 0.22) 0%, rgba(66, 27, 41, 0.42) 48%, #1D1015 86%)',
      }}
    >
      {/* Top bar */}
      <div className="relative z-10 flex items-center justify-center px-6 py-2">
        <div className="flex items-center gap-2.5">
          <NexoraBrandMark size={22} />
          <span
            className="text-xs font-semibold tracking-[0.22em] text-[#F1DDE0]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            NEXORA AI
          </span>
        </div>
      </div>

      {/* Live Video / Screen-Share Floating Previews */}
      {(cameraOn || screenOn) && (
        <div className="pointer-events-none fixed right-4 top-[max(4.25rem,calc(env(safe-area-inset-top)+3rem))] z-20 flex flex-col items-end gap-2.5 sm:right-6">
          {cameraOn && (
            <div className="pointer-events-auto relative h-28 w-22 overflow-hidden rounded-2xl border border-[#D28B96]/45 bg-[#421B29]/80 shadow-[0_10px_28px_rgba(0,0,0,0.5)] backdrop-blur-md sm:h-36 sm:w-28">
              <video
                ref={cameraVideoRef}
                muted
                playsInline
                autoPlay
                className="h-full w-full -scale-x-100 object-cover"
              />
              <span className="absolute bottom-1.5 left-1.5 rounded-full bg-[#1D1015]/75 px-2 py-0.5 text-[10px] font-medium text-[#F1DDE0]">
                Camera
              </span>
              <button
                type="button"
                onClick={stopCameraStream}
                aria-label="Close camera preview"
                className="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#1D1015]/75 text-[#F1DDE0] hover:bg-[#A64C61] transition-colors"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {screenOn && (
            <div className="pointer-events-auto relative h-24 w-36 overflow-hidden rounded-2xl border border-[#D28B96]/45 bg-[#421B29]/80 shadow-[0_10px_28px_rgba(0,0,0,0.5)] backdrop-blur-md sm:h-28 sm:w-44">
              <video
                ref={screenVideoRef}
                muted
                playsInline
                autoPlay
                className="h-full w-full object-contain bg-[#1D1015]"
              />
              <span className="absolute bottom-1.5 left-1.5 rounded-full bg-[#1D1015]/75 px-2 py-0.5 text-[10px] font-medium text-[#F1DDE0]">
                Screen
              </span>
              <button
                type="button"
                onClick={stopScreenStream}
                aria-label="Stop screen share preview"
                className="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#1D1015]/75 text-[#F1DDE0] hover:bg-[#A64C61] transition-colors"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Center 3D Energy Orb */}
      <div className="relative flex flex-1 flex-col items-center justify-center px-4">
        <div className="flex h-[300px] w-full max-w-[480px] items-center justify-center sm:h-[400px]">
          <LiveOrbCanvas state={liveState} audioLevelRef={audioLevelRef} />
        </div>

        {/* Status label & subtle live caption */}
        <div className="mt-2 min-h-[76px] max-w-md px-4 text-center">
          <p
            className="text-sm font-medium tracking-[0.12em] uppercase text-[#D28B96]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {STATUS_LABELS[liveState]}
          </p>
          {errorMessage ? (
            <p className="mt-2 text-xs leading-relaxed text-[#F1DDE0]/85">{errorMessage}</p>
          ) : toolStatus ? (
            <p className="mt-2 text-xs font-medium text-[#D28B96]">{toolStatus}</p>
          ) : transcript ? (
            <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-[#F1DDE0]">{transcript}</p>
          ) : (
            <p className="mt-2 text-xs text-[#D28B96]/85">
              {liveState === 'listening'
                ? 'Ask about live news, weather, US & India stocks, trading, or workouts'
                : liveState === 'muted'
                  ? 'Microphone is muted'
                  : liveState === 'connecting'
                    ? 'Opening secure voice stream'
                    : ''}
            </p>
          )}
        </div>
      </div>

      {/* Bottom area — optional notice/retry + four-button glass control bar */}
      <div className="relative z-10 flex w-full flex-col items-center gap-3 px-3 sm:px-6">
        {controlNotice && (
          <div
            role="status"
            aria-live="polite"
            className="flex max-w-[420px] items-center gap-2 rounded-full border border-[#D28B96]/40 bg-[#421B29]/88 px-4 py-2 text-center text-xs text-[#F1DDE0] shadow-[0_8px_24px_rgba(0,0,0,0.4)] backdrop-blur-md"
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

        {(liveState === 'error' || liveState === 'ended') && (
          <button
            type="button"
            onClick={() => setSessionAttempt((n) => n + 1)}
            aria-label="Reconnect live voice"
            className="inline-flex h-10 items-center gap-2 rounded-full border border-[#D28B96]/45 bg-[#421B29]/90 px-4 text-xs font-medium text-[#F1DDE0] shadow-[0_6px_20px_rgba(0,0,0,0.35)] backdrop-blur-md hover:bg-[#702B40] transition-colors whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5 text-[#D28B96]" />
            <span>Reconnect</span>
          </button>
        )}

        {/* Four-button horizontal rounded pill control dock */}
        <div
          role="toolbar"
          aria-label="Live voice controls"
          className="flex w-full max-w-[420px] items-center justify-between gap-2.5 rounded-full border border-[#D28B96]/30 bg-[#1D1015]/55 p-2 shadow-[0_14px_38px_rgba(0,0,0,0.52),0_0_32px_rgba(166,76,97,0.14),inset_0_1px_0_rgba(241,221,224,0.14)] backdrop-blur-md sm:gap-3.5 sm:p-2.5"
        >
          {/* 1. Camera Toggle */}
          <button
            type="button"
            onClick={() => {
              void toggleCamera();
            }}
            aria-label={cameraOn ? 'Turn camera off' : 'Turn camera on'}
            aria-pressed={cameraOn}
            title={cameraOn ? 'Turn camera off' : 'Turn camera on'}
            className={`relative inline-flex h-[56px] min-w-0 flex-1 items-center justify-center rounded-full border transition-[transform,background-color,border-color,box-shadow] duration-200 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] sm:h-[60px] ${
              cameraOn
                ? 'border-[#D28B96]/70 bg-[#702B40] text-[#F1DDE0] shadow-[0_0_20px_rgba(166,76,97,0.38),inset_0_1px_0_rgba(241,221,224,0.22)]'
                : 'border-[#D28B96]/30 bg-[#421B29]/90 text-[#F1DDE0] hover:border-[#D28B96]/55 hover:bg-[#702B40]/65'
            }`}
          >
            {cameraOn ? (
              <Video className="h-5 w-5 sm:h-[22px] sm:w-[22px]" strokeWidth={2} />
            ) : (
              <VideoOff className="h-5 w-5 text-[#D28B96] sm:h-[22px] sm:w-[22px]" strokeWidth={2} />
            )}
          </button>

          {/* 2. Screen Share Toggle */}
          <button
            type="button"
            onClick={() => {
              void toggleScreenShare();
            }}
            aria-label={screenOn ? 'Stop screen sharing' : 'Share screen'}
            aria-pressed={screenOn}
            title={screenOn ? 'Stop screen sharing' : 'Share screen'}
            className={`relative inline-flex h-[56px] min-w-0 flex-1 items-center justify-center rounded-full border transition-[transform,background-color,border-color,box-shadow] duration-200 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] sm:h-[60px] ${
              screenOn
                ? 'border-[#D28B96]/70 bg-[#702B40] text-[#F1DDE0] shadow-[0_0_20px_rgba(166,76,97,0.38),inset_0_1px_0_rgba(241,221,224,0.22)]'
                : 'border-[#D28B96]/30 bg-[#421B29]/90 text-[#F1DDE0] hover:border-[#D28B96]/55 hover:bg-[#702B40]/65'
            }`}
          >
            {screenOn ? (
              <MonitorOff className="h-5 w-5 sm:h-[22px] sm:w-[22px]" strokeWidth={2} />
            ) : (
              <MonitorUp className="h-5 w-5 text-[#D28B96] sm:h-[22px] sm:w-[22px]" strokeWidth={2} />
            )}
          </button>

          {/* 3. Microphone Mute / Unmute Toggle */}
          <button
            type="button"
            onClick={toggleMute}
            disabled={liveState === 'error' || liveState === 'ended'}
            aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
            aria-pressed={micActive}
            title={muted ? 'Unmute microphone' : 'Mute microphone'}
            className={`relative inline-flex h-[56px] min-w-0 flex-1 items-center justify-center rounded-full border transition-[transform,background-color,border-color,box-shadow] duration-200 active:scale-[0.94] disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] sm:h-[60px] ${
              micActive
                ? 'border-[#D28B96]/70 bg-[#702B40] text-[#F1DDE0] shadow-[0_0_20px_rgba(166,76,97,0.38),inset_0_1px_0_rgba(241,221,224,0.22)]'
                : 'border-[#D28B96]/35 bg-[#421B29]/90 text-[#D28B96] hover:border-[#D28B96]/60 hover:bg-[#702B40]/60'
            }`}
          >
            {muted ? (
              <MicOff className="h-5 w-5 text-[#D28B96] sm:h-[22px] sm:w-[22px]" strokeWidth={2} />
            ) : (
              <Mic className="h-5 w-5 sm:h-[22px] sm:w-[22px]" strokeWidth={2} />
            )}
          </button>

          {/* 4. End Live Button */}
          <button
            type="button"
            onClick={handleEnd}
            aria-label="End Live voice session"
            title="End Live"
            className="inline-flex h-[56px] min-w-0 flex-1 items-center justify-center rounded-full border border-[#F1DDE0]/30 bg-[#A64C61] text-white shadow-[0_0_26px_rgba(166,76,97,0.52),inset_0_1px_0_rgba(255,255,255,0.26)] transition-[transform,filter,box-shadow] duration-200 hover:brightness-110 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F1DDE0] sm:h-[60px]"
          >
            <PhoneOff className="h-5 w-5 text-white sm:h-[22px] sm:w-[22px]" strokeWidth={2.1} />
          </button>
        </div>
      </div>
    </div>
  );
}
