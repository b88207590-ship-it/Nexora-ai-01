import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import {
  ArrowUp,
  AudioLines,
  Camera,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Mic,
  Paperclip,
  Plus,
  Square,
  X,
} from 'lucide-react';
import { type Attachment } from '../types';
import { createSafeId } from '../utils/chatUtils';
import { downsampleFloat32ToPcm16Base64 } from '../lib/audio';
import {
  detectLanguageFromText,
  joinTranscriptParts,
  type DetectedLanguage,
} from '../utils/languageDetect';

interface ChatInputBarProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onOpenLive: () => void;
  attachments: Attachment[];
  onAddAttachments: (files: Attachment[]) => void;
  onRemoveAttachment: (id: string) => void;
  isStreaming: boolean;
  onAttachmentError?: (msg: string) => void;
  webSearchEnabled?: boolean;
  onToggleWebSearch?: () => void;
}

type VoiceStatus = 'idle' | 'connecting' | 'listening' | 'finalizing';

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext || w.webkitAudioContext || null;
}

const SILENCE_TIMEOUT_MS = 25_000;
const FINALIZE_TIMEOUT_MS = 850;
const SPEECH_RMS_THRESHOLD = 0.015;

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const ALLOWED_DOCS =
  'image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain,text/markdown,text/csv,application/json';
const ALLOWED_VIDEO = 'video/mp4,video/webm,video/quicktime,video/x-m4v';

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read selected file.'));
    reader.readAsDataURL(file);
  });
}

export function ChatInputBar({
  value,
  onChange,
  onSend,
  onStop,
  onOpenLive,
  attachments,
  onAddAttachments,
  onRemoveAttachment,
  isStreaming,
  onAttachmentError,
  webSearchEnabled = false,
  onToggleWebSearch,
}: ChatInputBarProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finalizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceSessionIdRef = useRef(0);
  const hasHeardSpeechRef = useRef(false);
  const sawServerErrorRef = useRef(false);
  const isStoppingRef = useRef(false);
  const baseTextRef = useRef('');
  const committedRef = useRef('');
  const interimRef = useRef('');
  const onChangeRef = useRef(onChange);
  const onErrorRef = useRef(onAttachmentError);
  const valueRef = useRef(value);

  const [menuOpen, setMenuOpen] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>('idle');
  const [detectedLang, setDetectedLang] = useState<DetectedLanguage | null>(null);

  const isVoiceActive = voiceStatus !== 'idle';
  const isRecording = voiceStatus === 'connecting' || voiceStatus === 'listening';

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onErrorRef.current = onAttachmentError;
  }, [onAttachmentError]);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 24), 140);
    el.style.height = `${nextHeight}px`;
  }, [value]);

  // Close attachment popover when clicking outside or pressing Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // Clean up active voice typing resources on unmount
  useEffect(() => {
    return () => {
      voiceSessionIdRef.current += 1;
      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
      if (finalizeTimerRef.current) clearTimeout(finalizeTimerRef.current);
      try {
        processorRef.current?.disconnect();
        sourceNodeRef.current?.disconnect();
        silentGainRef.current?.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
      if (wsRef.current) {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onerror = null;
        wsRef.current.onclose = null;
        try {
          wsRef.current.close();
        } catch {
          // Ignore close errors
        }
      }
    };
  }, []);

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !isStreaming;
  const showSendButton = isStreaming || canSend;

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (canSend) {
        stopRecording(true);
        onSend();
      }
    }
  };

  const handleFilesSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    setMenuOpen(false);
    if (files.length === 0) return;

    const remaining = Math.max(0, 4 - attachments.length);
    if (remaining === 0) {
      onAttachmentError?.('You can attach up to 4 files per message.');
      return;
    }

    const prepared: Attachment[] = [];
    for (const file of files.slice(0, remaining)) {
      const isVideo = file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name);
      if (isVideo) {
        if (file.size > MAX_VIDEO_BYTES) {
          onAttachmentError?.(`"${file.name}" exceeds the 50 MB video limit.`);
          continue;
        }
        const safeMime = file.type && file.type.startsWith('video/') ? file.type : 'video/mp4';
        prepared.push({
          id: createSafeId('att'),
          name: file.name || 'video.mp4',
          mimeType: safeMime,
          size: file.size,
          data: '',
          previewUrl: URL.createObjectURL(file),
          rawFile: file,
        });
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        onAttachmentError?.(`"${file.name}" exceeds the 5 MB limit.`);
        continue;
      }
      try {
        const base64 = await readFileAsBase64(file);
        const isImage = file.type.startsWith('image/');
        prepared.push({
          id: createSafeId('att'),
          name: file.name || (isImage ? 'photo.jpg' : 'file'),
          mimeType: file.type || (isImage ? 'image/jpeg' : 'text/plain'),
          size: file.size,
          data: base64,
          previewUrl: isImage ? `data:${file.type || 'image/jpeg'};base64,${base64}` : undefined,
        });
      } catch {
        onAttachmentError?.(`Unable to attach "${file.name}".`);
      }
    }
    if (prepared.length > 0) {
      onAddAttachments(prepared);
    }
  };

  const clearSilenceTimer = () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  };

  const clearFinalizeTimer = () => {
    if (finalizeTimerRef.current) {
      clearTimeout(finalizeTimerRef.current);
      finalizeTimerRef.current = null;
    }
  };

  const releaseAudioCapture = () => {
    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try {
        processorRef.current.disconnect();
      } catch {
        // Ignore
      }
      processorRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      sourceNodeRef.current = null;
    }
    if (silentGainRef.current) {
      try {
        silentGainRef.current.disconnect();
      } catch {
        // Ignore
      }
      silentGainRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => {});
      }
    }
  };

  const closeVoiceSocket = () => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore
      }
    }
  };

  const finishVoiceSession = (sessionId?: number) => {
    if (sessionId !== undefined && sessionId !== voiceSessionIdRef.current) return;
    clearSilenceTimer();
    clearFinalizeTimer();
    releaseAudioCapture();
    closeVoiceSocket();
    isStoppingRef.current = false;
    setVoiceStatus('idle');
  };

  const stopRecording = (immediate = false) => {
    clearSilenceTimer();
    releaseAudioCapture();

    const activeWs = wsRef.current;
    if (immediate || !activeWs || activeWs.readyState !== WebSocket.OPEN) {
      voiceSessionIdRef.current += 1;
      clearFinalizeTimer();
      closeVoiceSocket();
      isStoppingRef.current = false;
      setVoiceStatus('idle');
      return;
    }

    if (isStoppingRef.current) return;
    isStoppingRef.current = true;
    const sessionId = voiceSessionIdRef.current;
    setVoiceStatus('finalizing');

    try {
      activeWs.send(JSON.stringify({ type: 'end' }));
    } catch {
      finishVoiceSession(sessionId);
      return;
    }

    clearFinalizeTimer();
    finalizeTimerRef.current = setTimeout(() => {
      finishVoiceSession(sessionId);
    }, FINALIZE_TIMEOUT_MS);
  };

  const resetSilenceTimer = (sessionId: number) => {
    clearSilenceTimer();
    silenceTimerRef.current = setTimeout(() => {
      if (sessionId !== voiceSessionIdRef.current) return;
      const hadSpeech = hasHeardSpeechRef.current;
      stopRecording(false);
      if (!hadSpeech) {
        onErrorRef.current?.('No speech detected. Tap the microphone to try again.');
      }
    }, SILENCE_TIMEOUT_MS);
  };

  const startVoiceInput = async () => {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      onErrorRef.current?.('Voice typing is not supported in this browser.');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      onErrorRef.current?.('Voice typing requires microphone access in a supported browser.');
      return;
    }
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) {
      onErrorRef.current?.('Audio capture is not supported in this browser.');
      return;
    }

    const sessionId = voiceSessionIdRef.current + 1;
    voiceSessionIdRef.current = sessionId;
    isStoppingRef.current = false;
    hasHeardSpeechRef.current = false;
    sawServerErrorRef.current = false;
    baseTextRef.current = valueRef.current;
    committedRef.current = '';
    interimRef.current = '';
    setDetectedLang(null);
    setVoiceStatus('connecting');

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      if (sessionId !== voiceSessionIdRef.current) return;
      setVoiceStatus('idle');
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        onErrorRef.current?.('Microphone permission was denied. Allow mic access to use voice typing.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        onErrorRef.current?.('No microphone detected on this device.');
      } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
        onErrorRef.current?.('Microphone is currently in use by another app.');
      } else {
        onErrorRef.current?.('Unable to access the microphone. Please try again.');
      }
      return;
    }

    if (sessionId !== voiceSessionIdRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    streamRef.current = stream;

    let audioCtx: AudioContext;
    try {
      audioCtx = new AudioCtx({ sampleRate: 16000 });
    } catch {
      try {
        audioCtx = new AudioCtx();
      } catch {
        releaseAudioCapture();
        setVoiceStatus('idle');
        onErrorRef.current?.('Could not initialize audio capture on this device.');
        return;
      }
    }
    audioCtxRef.current = audioCtx;

    // Android browsers frequently suspend AudioContext until resumed in user gesture flow
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {});
    }

    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProtocol}//${window.location.host}/api/transcribe-live`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      releaseAudioCapture();
      setVoiceStatus('idle');
      onErrorRef.current?.('Could not connect to NEXORA AI voice typing.');
      return;
    }
    wsRef.current = ws;

    const applyTranscript = (nextCommitted: string, nextInterim: string, sampleText: string) => {
      committedRef.current = nextCommitted;
      interimRef.current = nextInterim;
      const detected = detectLanguageFromText(sampleText);
      if (detected) {
        setDetectedLang(detected);
      }
      const combined = joinTranscriptParts(baseTextRef.current, nextCommitted, nextInterim);
      onChangeRef.current(combined);
    };

    ws.onmessage = (event) => {
      if (sessionId !== voiceSessionIdRef.current) return;
      try {
        const msg = JSON.parse(String(event.data)) as {
          type?: string;
          state?: string;
          text?: string;
          error?: string;
        };
        if (msg.type === 'status') {
          if (msg.state === 'listening' && !isStoppingRef.current) {
            setVoiceStatus('listening');
          } else if (msg.state === 'ended') {
            finishVoiceSession(sessionId);
          }
        } else if (msg.type === 'interim' && typeof msg.text === 'string' && msg.text.trim()) {
          hasHeardSpeechRef.current = true;
          if (!isStoppingRef.current) resetSilenceTimer(sessionId);
          applyTranscript(committedRef.current, msg.text, msg.text);
        } else if (msg.type === 'final' && typeof msg.text === 'string' && msg.text.trim()) {
          hasHeardSpeechRef.current = true;
          if (!isStoppingRef.current) resetSilenceTimer(sessionId);
          const nextChunk = msg.text.trim();
          const prev = committedRef.current.trim();
          const merged = prev ? `${prev} ${nextChunk}` : nextChunk;
          applyTranscript(merged, '', nextChunk);
        } else if (msg.type === 'error' && msg.error) {
          sawServerErrorRef.current = true;
          onErrorRef.current?.(msg.error);
          finishVoiceSession(sessionId);
        }
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onerror = () => {
      if (sessionId !== voiceSessionIdRef.current) return;
      if (!sawServerErrorRef.current) {
        sawServerErrorRef.current = true;
        onErrorRef.current?.(
          hasHeardSpeechRef.current
            ? 'Voice connection was interrupted. Your transcribed text has been kept.'
            : 'Could not connect to NEXORA AI voice typing. Check your connection and try again.',
        );
      }
      finishVoiceSession(sessionId);
    };

    ws.onclose = () => {
      if (sessionId !== voiceSessionIdRef.current) return;
      finishVoiceSession(sessionId);
    };

    ws.onopen = () => {
      if (sessionId !== voiceSessionIdRef.current) return;
      resetSilenceTimer(sessionId);

      try {
        const source = audioCtx.createMediaStreamSource(stream);
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        const silentGain = audioCtx.createGain();
        silentGain.gain.value = 0;

        processor.onaudioprocess = (ev) => {
          if (sessionId !== voiceSessionIdRef.current || isStoppingRef.current) return;
          if (ws.readyState !== WebSocket.OPEN) return;
          const samples = ev.inputBuffer.getChannelData(0);
          const { base64, rms } = downsampleFloat32ToPcm16Base64(
            samples,
            audioCtx.sampleRate,
            16000,
          );
          if (rms > SPEECH_RMS_THRESHOLD) {
            hasHeardSpeechRef.current = true;
            resetSilenceTimer(sessionId);
          }
          try {
            ws.send(JSON.stringify({ type: 'audio', data: base64 }));
          } catch {
            // Ignore transient send error; onclose will handle cleanup
          }
        };

        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(audioCtx.destination);

        sourceNodeRef.current = source;
        processorRef.current = processor;
        silentGainRef.current = silentGain;
      } catch {
        onErrorRef.current?.('Unable to stream microphone audio on this device.');
        finishVoiceSession(sessionId);
      }
    };
  };

  const toggleVoiceInput = () => {
    if (voiceStatus === 'finalizing') return;
    if (isRecording) {
      stopRecording(false);
      return;
    }
    void startVoiceInput();
  };

  const liveStatusLabel =
    voiceStatus === 'connecting'
      ? 'Connecting…'
      : voiceStatus === 'finalizing'
        ? 'Finishing…'
        : 'Listening…';

  return (
    <div className="w-full px-3 sm:px-6 pb-[max(0.85rem,env(safe-area-inset-bottom))] pt-2">
      <div className="mx-auto w-full max-w-3xl">
        {/* Live Voice Typing Pill with Auto-Detected Language Indicator */}
        {isVoiceActive && (
          <div className="mb-2 flex items-center justify-between gap-2 px-1">
            <div
              role="status"
              aria-live="polite"
              className="nexora-glass-strong flex items-center gap-2.5 rounded-full px-3.5 py-1.5 text-xs text-[#F1DDE0]"
            >
              <span className="nexora-mic-pulse h-2 w-2 shrink-0 rounded-full bg-[#A64C61]" />
              {isRecording && (
                <span className="flex h-3.5 items-center gap-[2.5px]" aria-hidden="true">
                  <span className="nexora-wave-bar h-3 w-[2.5px] rounded-full bg-[#D28B96]" />
                  <span
                    className="nexora-wave-bar h-3.5 w-[2.5px] rounded-full bg-[#F1DDE0]"
                    style={{ animationDelay: '0.16s' }}
                  />
                  <span
                    className="nexora-wave-bar h-2.5 w-[2.5px] rounded-full bg-[#D28B96]"
                    style={{ animationDelay: '0.32s' }}
                  />
                </span>
              )}
              <span className="font-medium whitespace-nowrap">{liveStatusLabel}</span>
              <span
                aria-label={`Detected language: ${detectedLang ? detectedLang.label : 'Auto-detecting'}`}
                className="inline-flex items-center rounded-full border border-[#D28B96]/45 bg-[#702B40] px-2 py-0.5 text-[11px] font-semibold leading-none text-[#F1DDE0] whitespace-nowrap"
              >
                {detectedLang ? detectedLang.label : 'Auto'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => stopRecording(false)}
              disabled={voiceStatus === 'finalizing'}
              className="nexora-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-[#F1DDE0] hover:border-[#D28B96]/65 disabled:opacity-60 transition-colors"
            >
              <Square className="h-3 w-3 fill-[#A64C61] text-[#A64C61]" />
              <span>Stop</span>
            </button>
          </div>
        )}

        {/* Attached Files / Photos Preview Strip */}
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2 px-1">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="nexora-glass-pill flex items-center gap-2 rounded-2xl pl-2 pr-1.5 py-1.5 text-xs text-[#F1DDE0]"
              >
                {att.mimeType.startsWith('video/') ? (
                  <Film className="h-4 w-4 text-[#D28B96] shrink-0" />
                ) : att.previewUrl ? (
                  <img
                    src={att.previewUrl}
                    alt={att.name}
                    className="h-8 w-8 rounded-xl object-cover border border-[#D28B96]/35"
                  />
                ) : (
                  <FileText className="h-4 w-4 text-[#D28B96] shrink-0" />
                )}
                <span className="max-w-[130px] truncate">{att.name}</span>
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(att.id)}
                  aria-label={`Remove ${att.name}`}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#D28B96] hover:bg-[#702B40]/60 hover:text-[#F1DDE0] transition-colors"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Hidden Native File Inputs */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleFilesSelected}
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
        />
        <input
          ref={galleryInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={handleFilesSelected}
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ALLOWED_DOCS}
          onChange={handleFilesSelected}
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
        />
        <input
          ref={videoInputRef}
          type="file"
          accept={ALLOWED_VIDEO}
          onChange={handleFilesSelected}
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
        />

        {/* Exact single-row composer: [ + ] [ Reply to NEXORA AI   MIC ] [ LIVE ] */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (isStreaming) {
              onStop();
            } else if (canSend) {
              stopRecording(true);
              onSend();
            }
          }}
          className="relative flex items-end gap-2"
        >
          {/* BUTTON 1 — Far-Left Circular Glass Plus + Attachment Popover */}
          <div ref={menuRef} className="relative shrink-0">
            {menuOpen && (
              <div
                role="menu"
                aria-label="Attachment options"
                className="nexora-glass-strong absolute bottom-14 left-0 z-30 w-56 rounded-2xl p-1.5"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => cameraInputRef.current?.click()}
                  className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-[#F1DDE0] hover:bg-[#702B40]/55 transition-colors"
                >
                  <Camera className="h-4.5 w-4.5 text-[#D28B96] shrink-0" />
                  <span>Camera</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => galleryInputRef.current?.click()}
                  className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-[#F1DDE0] hover:bg-[#702B40]/55 transition-colors"
                >
                  <ImageIcon className="h-4.5 w-4.5 text-[#D28B96] shrink-0" />
                  <span>Photos & Gallery</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => videoInputRef.current?.click()}
                  className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-[#F1DDE0] hover:bg-[#702B40]/55 transition-colors"
                >
                  <Film className="h-4.5 w-4.5 text-[#D28B96] shrink-0" />
                  <span>Edit Video (MP4/MOV)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-[#F1DDE0] hover:bg-[#702B40]/55 transition-colors"
                >
                  <Paperclip className="h-4.5 w-4.5 text-[#D28B96] shrink-0" />
                  <span>Files & Documents</span>
                </button>
                {onToggleWebSearch && (
                  <div className="my-1 border-t border-[#D28B96]/15" />
                )}
                {onToggleWebSearch && (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={webSearchEnabled}
                    onClick={() => {
                      onToggleWebSearch();
                      setMenuOpen(false);
                    }}
                    className={`flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-sm font-medium transition-colors ${
                      webSearchEnabled
                        ? 'bg-[#702B40] text-[#F1DDE0]'
                        : 'text-[#F1DDE0] hover:bg-[#702B40]/55'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Globe className="h-4 w-4 text-[#D28B96] shrink-0" />
                      <span>Web Search</span>
                    </span>
                    <span className="text-[11px] font-semibold text-[#D28B96]">
                      {webSearchEnabled ? 'ON' : 'OFF'}
                    </span>
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label="Open attachment options"
              aria-expanded={menuOpen}
              className="nexora-glass-pill inline-flex h-11 w-11 items-center justify-center rounded-full text-[#F1DDE0] hover:border-[#D28B96]/65 active:scale-[0.95] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
            >
              <Plus
                className={`h-5 w-5 transition-transform duration-200 ${menuOpen ? 'rotate-45 text-[#D28B96]' : ''}`}
                strokeWidth={2}
              />
            </button>
          </div>

          {/* BUTTON 2 + BUTTON 3 — Glass Input Capsule ("Message NEXORA AI") + Microphone */}
          <div className="nexora-glass-pill nexora-composer-pill flex min-w-0 flex-1 items-end gap-1 rounded-[24px] pl-4 pr-1.5 py-1 transition-all">
            <textarea
              ref={textareaRef}
              rows={1}
              value={value}
              onChange={(e) => {
                const next = e.target.value;
                if (isVoiceActive) {
                  baseTextRef.current = next;
                  committedRef.current = '';
                  interimRef.current = '';
                }
                onChange(next);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Message NEXORA AI"
              aria-label="Message NEXORA AI"
              className="nexora-scroll max-h-36 min-h-[24px] min-w-0 flex-1 resize-none bg-transparent py-[7px] text-[15px] leading-6 text-[#F1DDE0] placeholder:text-[#D28B96]/70 focus:outline-none"
            />

            {/* BUTTON 3 — Microphone icon immediately after the input */}
            <button
              type="button"
              onClick={toggleVoiceInput}
              disabled={voiceStatus === 'finalizing'}
              aria-label={isRecording ? 'Stop voice input' : 'Voice input'}
              aria-pressed={isRecording}
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-transform disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] ${
                isRecording
                  ? 'nexora-mic-pulse bg-[#A64C61] text-[#F1DDE0]'
                  : 'text-[#D28B96] hover:bg-[#702B40]/55 hover:text-[#F1DDE0] active:scale-[0.94]'
              }`}
            >
              {isRecording ? (
                <Square className="h-3.5 w-3.5 fill-[#F1DDE0] text-[#F1DDE0]" />
              ) : (
                <Mic className="h-5 w-5" strokeWidth={2} />
              )}
            </button>

            {/* Compact Send / Stop action right after mic when typing or streaming */}
            {showSendButton && (
              isStreaming ? (
                <button
                  type="submit"
                  aria-label="Stop response"
                  className="nexora-accent-button inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full active:scale-[0.94] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!canSend}
                  aria-label="Send message"
                  className="nexora-accent-button inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full active:scale-[0.94] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
                >
                  <ArrowUp className="h-4.5 w-4.5" strokeWidth={2.4} />
                </button>
              )
            )}
          </div>

          {/* BUTTON 4 — Circular Burgundy Highlight LIVE Audio-Waveform Button (#A64C61) */}
          <button
            type="button"
            onClick={() => {
              stopRecording(true);
              onOpenLive();
            }}
            aria-label="Start live voice conversation"
            className="nexora-live-button inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#F1DDE0] active:scale-[0.94] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
          >
            <AudioLines className="relative z-10 h-5 w-5 drop-shadow-[0_1px_2px_rgba(29,16,21,0.45)]" strokeWidth={2.2} />
          </button>
        </form>
      </div>
    </div>
  );
}
