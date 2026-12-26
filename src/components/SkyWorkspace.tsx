import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Download,
  ExternalLink,
  Mic,
  MicOff,
  Power,
  X,
} from 'lucide-react';
import {
  confirmSkyVoiceAction,
  controlSkySession,
  fetchSkyState,
  sendSkyVoiceCommand,
  stopSkyVoiceTask,
  updateSkySettings,
  type SkyCursorState,
  type SkyVoiceHistoryItem,
} from '../lib/skyClient';
import { runImageJobAndWait } from '../lib/imageBackendClient';
import {
  ContinuousVoiceManager,
  getBrowserSpeechRecognitionCtor,
} from '../lib/continuousVoiceManager';
import { NexoraAiCursor } from './NexoraAiCursor';

interface SkyWorkspaceProps {
  supabaseAccessToken?: string | null;
  preferredLanguageHint?: string;
  onBackToChat: () => void;
  onOpenSettings?: () => void;
}

type VoicePhase =
  | 'off'
  | 'requesting_mic'
  | 'listening'
  | 'thinking'
  | 'executing'
  | 'speaking'
  | 'awaiting_confirmation'
  | 'error';

function detectClientPlatform(): string {
  if (typeof navigator === 'undefined') return 'Browser';
  const ua = navigator.userAgent || '';
  if (/ipad/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'iPadOS';
  if (/iphone/i.test(ua)) return 'iOS';
  if (/android/i.test(ua)) return 'Android';
  if (/windows/i.test(ua)) return 'Windows';
  if (/macintosh|mac os/i.test(ua)) return 'macOS';
  return 'Web';
}

function isIpadBrowser(): boolean {
  return detectClientPlatform() === 'iPadOS';
}

function detectSpeechLang(hint?: string): string {
  const lower = (hint || '').toLowerCase();
  if (lower.includes('telugu') || lower.includes('తెలుగు')) return 'te-IN';
  if (lower.includes('hindi') || lower.includes('हिन्दी')) return 'hi-IN';
  if (lower.includes('tamil') || lower.includes('தமிழ்')) return 'ta-IN';
  if (lower.includes('malayalam')) return 'ml-IN';
  if (lower.includes('kannada')) return 'kn-IN';
  if (typeof navigator !== 'undefined' && navigator.language) {
    if (navigator.language.startsWith('te')) return 'te-IN';
    if (navigator.language.startsWith('hi')) return 'hi-IN';
    if (navigator.language.startsWith('ta')) return 'ta-IN';
    return navigator.language.includes('-') ? navigator.language : 'en-IN';
  }
  return 'en-IN';
}

function SkyBrandEmblem({ active }: { active: boolean }) {
  return (
    <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true" className="shrink-0">
      <circle
        cx="16"
        cy="16"
        r="14"
        stroke={active ? '#F1DDE0' : '#D28B96'}
        strokeOpacity={active ? '0.68' : '0.4'}
        strokeWidth="1.25"
      />
      <path d="M7 18.5C11.5 11 20.5 11 25 18.5" stroke="#F1DDE0" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="16" cy="16" r="2.8" fill={active ? '#F1DDE0' : '#D28B96'} />
    </svg>
  );
}

/**
 * NEXORA SKY — Universal AI Cursor & Autonomous Voice Control.
 * Clean SKY ON / SKY OFF controls only (no device selection or extra menus).
 * Live AI cursor appears strictly while SKY is ON and follows real connector or in-app element coordinates.
 */
export function SkyWorkspace({
  supabaseAccessToken = null,
  preferredLanguageHint = '',
  onBackToChat,
}: SkyWorkspaceProps) {
  const [enabled, setEnabled] = useState(false);
  const [phase, setPhase] = useState<VoicePhase>('off');
  const [micLive, setMicLive] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [statusMessage, setStatusMessage] = useState('Tap SKY ON to start voice & live AI cursor control.');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [currentRecord, setCurrentRecord] = useState<SkyVoiceHistoryItem | null>(null);
  const [pendingActionUrl, setPendingActionUrl] = useState<{ url: string; label: string } | null>(null);
  const [generatedDoc, setGeneratedDoc] = useState<{ title: string; filename: string; content: string } | null>(null);
  const [generatedImageUrl, setGeneratedImageUrl] = useState<string | null>(null);
  const [busyConfirm, setBusyConfirm] = useState(false);

  // Live AI cursor state (only visible when enabled === true)
  const [liveCursor, setLiveCursor] = useState<SkyCursorState | null>(null);
  const [liveFrame, setLiveFrame] = useState<string | null>(null);

  const enabledRef = useRef(false);
  const phaseRef = useRef<VoicePhase>('off');
  const seqRef = useRef(1);
  const voiceManagerRef = useRef<ContinuousVoiceManager | null>(null);
  const commandQueueRef = useRef<string[]>([]);
  const processingQueueRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const speechLangRef = useRef(detectSpeechLang(preferredLanguageHint));

  const setPhaseSync = useCallback((next: VoicePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  useEffect(() => {
    speechLangRef.current = detectSpeechLang(preferredLanguageHint);
    voiceManagerRef.current?.updateLanguage();
  }, [preferredLanguageHint]);

  // Move live AI cursor to an actual in-app DOM element (used on iPadOS / browser without external companion)
  const interactWithDomElement = useCallback(
    async (el: HTMLElement | null, action: 'click' | 'focus', label: string): Promise<boolean> => {
      if (!el || !enabledRef.current) return false;
      const rect = el.getBoundingClientRect();
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      const cx = Math.max(0, Math.min(1, (rect.left + rect.width / 2) / vw));
      const cy = Math.max(0, Math.min(1, (rect.top + rect.height / 2) / vh));
      const targetRect = {
        x: Math.max(0, Math.min(1, rect.left / vw)),
        y: Math.max(0, Math.min(1, rect.top / vh)),
        width: Math.max(0, Math.min(1, rect.width / vw)),
        height: Math.max(0, Math.min(1, rect.height / vh)),
      };
      seqRef.current += 1;
      setLiveCursor({
        x: cx,
        y: cy,
        active: true,
        label,
        event: 'move',
        targetRect,
        seq: seqRef.current,
        updatedAt: new Date().toISOString(),
      });
      await new Promise((r) => window.setTimeout(r, 340));
      if (!enabledRef.current) return false;
      seqRef.current += 1;
      setLiveCursor({
        x: cx,
        y: cy,
        active: true,
        label,
        event: action === 'click' ? 'click' : 'type',
        targetRect,
        seq: seqRef.current,
        updatedAt: new Date().toISOString(),
      });
      if (action === 'click') el.click();
      else el.focus();
      return true;
    },
    [],
  );

  // Execute supported in-app voice actions directly on real DOM elements (works everywhere including iPadOS)
  const tryInAppAction = useCallback(
    async (command: string): Promise<string | null> => {
      const lower = command.trim().toLowerCase();
      if (/\b(scroll down|page down)\b/i.test(lower) || /కిందకు స్క్రోల్/i.test(command)) {
        seqRef.current += 1;
        setLiveCursor({
          x: 0.5,
          y: 0.72,
          active: true,
          label: 'Scrolling down',
          event: 'scroll',
          seq: seqRef.current,
          updatedAt: new Date().toISOString(),
        });
        scrollContainerRef.current?.scrollBy({ top: 320, behavior: 'smooth' });
        return 'Scrolled down.';
      }
      if (/\b(scroll up|page up)\b/i.test(lower) || /పైకి స్క్రోల్/i.test(command)) {
        seqRef.current += 1;
        setLiveCursor({
          x: 0.5,
          y: 0.28,
          active: true,
          label: 'Scrolling up',
          event: 'scroll',
          seq: seqRef.current,
          updatedAt: new Date().toISOString(),
        });
        scrollContainerRef.current?.scrollBy({ top: -320, behavior: 'smooth' });
        return 'Scrolled up.';
      }
      if (/\b(click (?:this|here|that|it))\b/i.test(lower) || /(ఇక్కడ క్లిక్|దీన్ని క్లిక్|క్లిక్ చేయి)/i.test(command)) {
        const target =
          document.querySelector<HTMLElement>('[data-testid="sky-open-link"]') ||
          (document.activeElement instanceof HTMLElement ? document.activeElement : null);
        if (target && target !== document.body && (await interactWithDomElement(target, 'click', 'Clicking target'))) {
          return 'Clicked target element.';
        }
      }
      if (/\b(go back|back to chat)\b/i.test(lower) || /వెనక్కి వెళ్ళు/i.test(command)) {
        const backBtn = document.querySelector<HTMLElement>('[aria-label="Back to chat"]');
        if (await interactWithDomElement(backBtn, 'click', 'Going back')) {
          return 'Going back.';
        }
      }
      return null;
    },
    [interactWithDomElement],
  );

  const stopSpeechPlayback = useCallback(() => {
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // Ignore
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  }, []);

  const speakText = useCallback(
    async (text: string, lang: string) => {
      const clean = (text || '')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
        .replace(/[#*_`>~]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 600);

      if (!clean || !enabledRef.current) {
        if (enabledRef.current && phaseRef.current !== 'awaiting_confirmation') {
          setPhaseSync('listening');
          voiceManagerRef.current?.resumeAfterTts();
        }
        return;
      }

      // Mute microphone only during TTS playback so SKY never triggers on its own voice.
      voiceManagerRef.current?.pauseForTts();
      stopSpeechPlayback();
      setPhaseSync('speaking');

      const timeoutMs = Math.max(4000, Math.min(20000, clean.length * 140));

      try {
        const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
        const voices = synth ? synth.getVoices() : [];
        const prefix = lang.split('-')[0].toLowerCase();
        const match = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));

        if (synth && (prefix === 'en' || match)) {
          await new Promise<void>((resolve) => {
            let settled = false;
            const done = () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              resolve();
            };
            const timer = window.setTimeout(done, timeoutMs);
            const u = new SpeechSynthesisUtterance(clean);
            u.lang = match?.lang || lang;
            if (match) u.voice = match;
            u.rate = 1.02;
            u.onend = done;
            u.onerror = done;
            try {
              synth.speak(u);
            } catch {
              done();
            }
          });
          return;
        }

        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: clean }),
        });
        if (!res.ok || !enabledRef.current) return;
        const blob = await res.blob();
        if (!enabledRef.current) return;
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        const audio = new Audio(url);
        audioRef.current = audio;
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            resolve();
          };
          const timer = window.setTimeout(done, timeoutMs);
          audio.onended = done;
          audio.onerror = done;
          void audio.play().catch(done);
        });
      } catch {
        // Silent fallback — always resume continuous listening below.
      } finally {
        stopSpeechPlayback();
        if (enabledRef.current) {
          if (phaseRef.current !== 'awaiting_confirmation') {
            setPhaseSync('listening');
          }
          voiceManagerRef.current?.resumeAfterTts();
        }
      }
    },
    [setPhaseSync, stopSpeechPlayback],
  );

  const executeSingleCommand = useCallback(
    async (spokenCommand: string) => {
      const cleaned = spokenCommand.trim();
      if (!cleaned || !enabledRef.current) return;

      stopSpeechPlayback();
      setErrorMessage(null);
      setPendingActionUrl(null);
      setGeneratedDoc(null);
      setGeneratedImageUrl(null);
      setPhaseSync('thinking');
      setStatusMessage(`Heard: "${cleaned}"`);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        // Real in-app DOM actions first (works everywhere including iPadOS)
        const localResult = await tryInAppAction(cleaned);
        if (localResult) {
          if (!enabledRef.current) return;
          setStatusMessage(localResult);
          await speakText(localResult, speechLangRef.current);
          return;
        }

        const res = await sendSkyVoiceCommand(
          {
            command: cleaned,
            language: speechLangRef.current,
            platform: detectClientPlatform(),
          },
          supabaseAccessToken,
          controller.signal,
        );

        if (!enabledRef.current) return;
        setCurrentRecord(res.record);
        setStatusMessage(res.spokenText || res.record.aiResponse || 'Done.');

        if (res.openUrl) {
          setPendingActionUrl({ url: res.openUrl, label: res.openLabel || 'Open link' });
          // Open target site cleanly while keeping continuous listening alive in this tab.
          try {
            window.open(res.openUrl, '_blank', 'noopener,noreferrer');
          } catch {
            // Popup blocker fallback link stays visible below.
          }
          window.setTimeout(() => {
            const linkEl = document.querySelector<HTMLElement>('[data-testid="sky-open-link"]');
            void interactWithDomElement(linkEl, 'focus', `Ready: ${res.openLabel || 'Link'}`);
          }, 120);
        }

        if (res.document) {
          setGeneratedDoc(res.document);
        }

        if (res.triggerImagePrompt) {
          setPhaseSync('executing');
          try {
            const imgResult = await runImageJobAndWait({
              jobType: 'generate',
              prompt: res.triggerImagePrompt,
              aspectRatio: '1:1',
              style: 'photorealistic',
              accessToken: supabaseAccessToken || undefined,
            });
            const first = imgResult.job.result_payload?.images?.[0] || imgResult.job.result_payload;
            const imgUrl =
              first?.imageUrl ||
              (first?.data ? `data:${first.mimeType || 'image/png'};base64,${first.data}` : null);
            if (imgUrl) {
              setGeneratedImageUrl(imgUrl);
              setStatusMessage('Your image is ready.');
              await speakText('Your image is ready.', speechLangRef.current);
              return;
            }
          } catch (imgErr) {
            if (!controller.signal.aborted) {
              setErrorMessage(imgErr instanceof Error ? imgErr.message : 'Image generation failed.');
            }
          }
        }

        if (res.record.status === 'awaiting_confirmation') {
          setPhaseSync('awaiting_confirmation');
          await speakText(res.spokenText, res.record.language || speechLangRef.current);
          return;
        }

        await speakText(res.spokenText, res.record.language || speechLangRef.current);
      } catch (err) {
        if (controller.signal.aborted || !enabledRef.current) return;
        const msg = err instanceof Error ? err.message : 'Could not run command.';
        setErrorMessage(msg);
        setStatusMessage(msg);
        setPhaseSync('listening');
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (enabledRef.current) {
          if (phaseRef.current !== 'awaiting_confirmation') {
            setPhaseSync('listening');
          }
          voiceManagerRef.current?.markCycleComplete();
        }
      }
    },
    [
      interactWithDomElement,
      setPhaseSync,
      speakText,
      stopSpeechPlayback,
      supabaseAccessToken,
      tryInAppAction,
    ],
  );

  // Sequential FIFO queue so consecutive commands never drop or collide
  const drainCommandQueue = useCallback(async () => {
    if (processingQueueRef.current) return;
    processingQueueRef.current = true;
    try {
      while (enabledRef.current && commandQueueRef.current.length > 0) {
        const next = commandQueueRef.current.shift();
        if (next) {
          await executeSingleCommand(next);
        }
      }
    } finally {
      processingQueueRef.current = false;
      if (enabledRef.current && commandQueueRef.current.length > 0) {
        void drainCommandQueue();
      } else if (enabledRef.current) {
        if (phaseRef.current !== 'awaiting_confirmation') {
          setPhaseSync('listening');
        }
        voiceManagerRef.current?.ensureAlive();
      }
    }
  }, [executeSingleCommand, setPhaseSync]);

  const enqueueVoiceCommand = useCallback(
    (command: string) => {
      const cleaned = command.trim();
      if (!cleaned || !enabledRef.current) return;
      // Keep queue bounded to avoid runaway backlogs
      if (commandQueueRef.current.length >= 12) {
        commandQueueRef.current.shift();
      }
      commandQueueRef.current.push(cleaned);
      void drainCommandQueue();
    },
    [drainCommandQueue],
  );

  const turnOff = useCallback(
    async (syncBackend = true, preserveErrorMessage = false) => {
      enabledRef.current = false;
      setEnabled(false);
      commandQueueRef.current = [];
      processingQueueRef.current = false;
      voiceManagerRef.current?.stop();
      stopSpeechPlayback();
      abortRef.current?.abort();
      abortRef.current = null;
      setMicLive(false);
      setInterimTranscript('');
      setLiveCursor(null);
      setLiveFrame(null);
      setPhaseSync('off');
      if (!preserveErrorMessage) {
        setErrorMessage(null);
      }
      setStatusMessage('SKY is OFF. Voice recognition and AI cursor stopped.');
      if (syncBackend) {
        await Promise.allSettled([
          updateSkySettings({ enabled: false }, supabaseAccessToken),
          controlSkySession('stop', supabaseAccessToken),
          stopSkyVoiceTask(supabaseAccessToken),
        ]);
      }
    },
    [setPhaseSync, stopSpeechPlayback, supabaseAccessToken],
  );

  // Build single persistent ContinuousVoiceManager instance
  useEffect(() => {
    const manager = new ContinuousVoiceManager({
      createRecognition: () => {
        const Ctor = getBrowserSpeechRecognitionCtor();
        return Ctor ? new Ctor() : null;
      },
      getLanguage: () => speechLangRef.current,
      onFinalCommand: (transcript) => {
        enqueueVoiceCommand(transcript);
      },
      onInterim: (transcript) => {
        setInterimTranscript(transcript);
      },
      onListeningChange: (active) => {
        setMicLive(active);
        if (active && enabledRef.current && phaseRef.current !== 'thinking' && phaseRef.current !== 'executing' && phaseRef.current !== 'speaking' && phaseRef.current !== 'awaiting_confirmation') {
          setPhaseSync('listening');
        }
      },
      onRecoverableError: () => {
        // Keep listening continuously; manager handles safe backoff retry automatically.
        if (enabledRef.current && phaseRef.current !== 'awaiting_confirmation') {
          setStatusMessage('Listening… Speak naturally in Telugu, English, or Hindi.');
        }
      },
      onFatalError: (_code, message) => {
        setErrorMessage(message);
        void turnOff(true, true);
      },
    });
    voiceManagerRef.current = manager;

    return () => {
      manager.stop();
      voiceManagerRef.current = null;
    };
  }, [enqueueVoiceCommand, setPhaseSync, turnOff]);

  // Recover continuous listening immediately when returning from another tab/app (e.g. YouTube / Instagram / Chrome)
  useEffect(() => {
    const recoverListener = () => {
      if (!enabledRef.current) return;
      if (document.visibilityState === 'hidden') return;
      if (phaseRef.current === 'speaking') return;
      voiceManagerRef.current?.ensureAlive();
    };
    document.addEventListener('visibilitychange', recoverListener);
    window.addEventListener('focus', recoverListener);
    return () => {
      document.removeEventListener('visibilitychange', recoverListener);
      window.removeEventListener('focus', recoverListener);
    };
  }, []);

  const turnOn = useCallback(async () => {
    setErrorMessage(null);
    setPhaseSync('requesting_mic');
    setStatusMessage('Starting voice recognition & AI cursor…');

    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const t of stream.getTracks()) t.stop();
      } catch {
        setPhaseSync('error');
        setErrorMessage('Microphone permission is required for SKY ON.');
        return;
      }
    }

    enabledRef.current = true;
    setEnabled(true);
    commandQueueRef.current = [];

    // Show live AI cursor anchored cleanly at center when SKY turns ON
    seqRef.current += 1;
    setLiveCursor({
      x: 0.5,
      y: 0.42,
      active: true,
      label: 'SKY active',
      event: 'move',
      seq: seqRef.current,
      updatedAt: new Date().toISOString(),
    });

    await Promise.allSettled([
      updateSkySettings({ enabled: true, liveMouseCursor: true, cursorAnimation: true }, supabaseAccessToken),
      controlSkySession('start', supabaseAccessToken),
    ]);

    const started = voiceManagerRef.current?.start() ?? false;
    if (started) {
      setPhaseSync('listening');
      setStatusMessage('Listening… Speak naturally in Telugu, English, or Hindi.');
    }
  }, [setPhaseSync, supabaseAccessToken]);

  const handleConfirm = async (approved: boolean) => {
    if (!currentRecord) return;
    setBusyConfirm(true);
    try {
      const res = await confirmSkyVoiceAction(currentRecord.id, approved, supabaseAccessToken);
      setCurrentRecord(res.record);
      setStatusMessage(res.spokenText);
      if (enabledRef.current) {
        await speakText(res.spokenText, res.record.language || speechLangRef.current);
      } else {
        setPhaseSync('off');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to process confirmation.');
    } finally {
      setBusyConfirm(false);
    }
  };

  const handleDownloadDocument = () => {
    if (!generatedDoc) return;
    const blob = new Blob([generatedDoc.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = generatedDoc.filename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // Subscribe to live backend WebSocket for real companion/extension cursor & screen frames
  useEffect(() => {
    let active = true;
    void fetchSkyState(supabaseAccessToken)
      .then((snap) => {
        if (!active) return;
        if (snap.settings.enabled) {
          setStatusMessage('Tap SKY ON to activate voice & live AI cursor on this device.');
        }
      })
      .catch(() => {});

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = new URL(`${proto}//${window.location.host}/api/sky/ws`);
    if (supabaseAccessToken) wsUrl.searchParams.set('token', supabaseAccessToken);
    const ws = new WebSocket(wsUrl.toString());

    ws.onmessage = (evt) => {
      if (!active || !enabledRef.current) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(evt.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === 'sky:cursor' && msg.cursor) {
        setLiveCursor(msg.cursor as SkyCursorState);
      } else if (msg.type === 'sky:frame' && typeof msg.dataUrl === 'string') {
        setLiveFrame(msg.dataUrl);
      } else if (msg.type === 'sky:frame_clear') {
        setLiveFrame(null);
      } else if (msg.type === 'sky:voice_command' && typeof msg.command === 'string') {
        enqueueVoiceCommand(msg.command);
      } else if (msg.type === 'sky:state' && msg.session) {
        const s = msg.session as { status?: string; currentActionLabel?: string | null };
        if (s.status === 'stopped' || s.status === 'emergency_stopped') {
          void turnOff(false);
        } else if (s.currentActionLabel) {
          setStatusMessage(s.currentActionLabel);
        }
      }
    };

    return () => {
      active = false;
      enabledRef.current = false;
      ws.close();
      voiceManagerRef.current?.stop();
      stopSpeechPlayback();
      abortRef.current?.abort();
    };
  }, [enqueueVoiceCommand, stopSpeechPlayback, supabaseAccessToken, turnOff]);

  const phaseLabel =
    phase === 'off'
      ? 'SKY OFF'
      : phase === 'requesting_mic'
        ? 'Starting…'
        : phase === 'listening'
          ? 'SKY ON · Listening'
          : phase === 'thinking'
            ? 'Understanding…'
            : phase === 'executing'
              ? 'Executing…'
              : phase === 'speaking'
                ? 'Speaking…'
                : phase === 'awaiting_confirmation'
                  ? 'Confirmation required'
                  : 'Attention needed';

  return (
    <div className="relative z-10 flex h-full w-full flex-col overflow-hidden bg-[#1D1015] bg-[radial-gradient(ellipse_75%_55%_at_50%_18%,rgba(112,43,64,0.48),transparent_68%),radial-gradient(ellipse_70%_50%_at_80%_92%,rgba(166,76,97,0.22),transparent_70%)] text-[#F1DDE0]">
      {/* Visible AI Cursor — strictly appears ONLY when SKY is ON */}
      <NexoraAiCursor
        cursor={liveCursor}
        enabled={enabled}
        animated={true}
        mode="both"
        fullscreen={true}
      />

      {/* Minimal Header — Identity + Back + Mic Indicator */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#D28B96]/15 bg-[#1D1015]/80 px-4 py-3 backdrop-blur-md sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={() => {
              if (enabledRef.current) void turnOff(false);
              onBackToChat();
            }}
            aria-label="Back to chat"
            className="nexora-glass-pill inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#D28B96] hover:text-[#F1DDE0] transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <SkyBrandEmblem active={enabled} />
          <div className="min-w-0">
            <h1
              className="truncate text-sm font-semibold tracking-[0.16em] text-[#F1DDE0]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              NEXORA SKY
            </h1>
            <p className="truncate text-[11px] text-[#D28B96]/85">{phaseLabel}</p>
          </div>
        </div>

        <div className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium">
          {micLive ? (
            <>
              <span className="h-2 w-2 rounded-full bg-[#D28B96] animate-pulse" />
              <Mic className="h-3.5 w-3.5 text-[#D28B96]" />
              <span className="hidden sm:inline text-[#F1DDE0]">Active</span>
            </>
          ) : (
            <>
              <MicOff className="h-3.5 w-3.5 text-[#D28B96]/60" />
              <span className="hidden sm:inline text-[#D28B96]/65">Inactive</span>
            </>
          )}
        </div>
      </header>

      {/* Clean Centered Stage — SKY ON / SKY OFF ONLY */}
      <main
        ref={scrollContainerRef}
        className="nexora-scroll flex flex-1 flex-col items-center justify-center overflow-y-auto px-5 py-8"
      >
        <div className="flex w-full max-w-md flex-col items-center text-center">
          {/* Optional Live Screen Frame (strictly while streaming during SKY ON) */}
          {enabled && liveFrame && (
            <div className="mb-6 w-full overflow-hidden rounded-2xl border border-[#D28B96]/30 bg-[#160B10] shadow-2xl">
              <img
                src={liveFrame}
                alt="Live screen preview"
                className="aspect-video w-full object-contain"
              />
            </div>
          )}

          {/* Soft Aura + Main SKY ON / SKY OFF Control */}
          <div className="relative flex h-52 w-52 items-center justify-center">
            <div
              aria-hidden="true"
              className={`absolute inset-0 rounded-full border border-[#D28B96]/25 transition-all duration-700 ${
                micLive || phase === 'speaking'
                  ? 'scale-105 opacity-100 animate-ping'
                  : enabled
                    ? 'scale-100 opacity-50'
                    : 'scale-90 opacity-0'
              }`}
              style={{ animationDuration: phase === 'speaking' ? '1.8s' : '2.6s' }}
            />
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label={enabled ? 'SKY OFF' : 'SKY ON'}
              onClick={() => void (enabled ? turnOff(true) : turnOn())}
              className={`relative flex h-36 w-36 flex-col items-center justify-center gap-2 rounded-full border transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] ${
                enabled
                  ? 'border-[#F1DDE0]/55 bg-[linear-gradient(145deg,#A64C61,#702B40)] text-[#F1DDE0] shadow-[0_0_46px_rgba(210,139,150,0.36)]'
                  : 'border-[#D28B96]/30 bg-[#421B29]/75 text-[#D28B96] hover:border-[#D28B96]/55 hover:text-[#F1DDE0]'
              }`}
            >
              <Power className="h-8 w-8" />
              <span
                className="text-sm font-semibold tracking-[0.18em]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                {enabled ? 'SKY ON' : 'SKY OFF'}
              </span>
            </button>
          </div>

          {/* Explicit SKY ON / SKY OFF Quick Buttons */}
          <div className="mt-4 flex items-center gap-2.5">
            <button
              type="button"
              aria-pressed={enabled}
              onClick={() => void (!enabled ? turnOn() : undefined)}
              className={`min-h-[40px] rounded-xl border px-5 text-xs font-semibold tracking-[0.14em] transition-colors ${
                enabled
                  ? 'border-[#F1DDE0]/50 bg-[#A64C61] text-[#F1DDE0]'
                  : 'border-[#D28B96]/28 bg-[#2A131C]/80 text-[#D28B96] hover:border-[#D28B96]/55 hover:text-[#F1DDE0]'
              }`}
            >
              SKY ON
            </button>
            <button
              type="button"
              aria-pressed={!enabled}
              onClick={() => void (enabled ? turnOff(true) : undefined)}
              className={`min-h-[40px] rounded-xl border px-5 text-xs font-semibold tracking-[0.14em] transition-colors ${
                !enabled
                  ? 'border-[#D28B96]/50 bg-[#421B29] text-[#F1DDE0]'
                  : 'border-[#D28B96]/28 bg-[#2A131C]/80 text-[#D28B96] hover:border-[#D28B96]/55 hover:text-[#F1DDE0]'
              }`}
            >
              SKY OFF
            </button>
          </div>

          <p className="mt-5 min-h-[2.5rem] text-sm leading-relaxed text-[#F1DDE0]/95">
            {interimTranscript ? `"${interimTranscript}"` : statusMessage}
          </p>

          {/* Sensitive Action Confirmation */}
          {currentRecord?.status === 'awaiting_confirmation' && currentRecord.pendingAction && (
            <div className="nexora-glass-card mt-5 w-full rounded-2xl p-4 text-left space-y-3">
              <p className="text-xs font-semibold text-[#F1DDE0]">Confirmation required</p>
              <p className="text-xs leading-relaxed text-[#D28B96]/90">
                {currentRecord.pendingAction.description}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyConfirm}
                  onClick={() => void handleConfirm(true)}
                  className="nexora-accent-button inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Confirm</span>
                </button>
                <button
                  type="button"
                  disabled={busyConfirm}
                  onClick={() => void handleConfirm(false)}
                  className="nexora-glass-pill inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl text-xs font-medium text-[#F1DDE0] disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Cancel</span>
                </button>
              </div>
            </div>
          )}

          {/* Action Result (only shown when produced) */}
          {(pendingActionUrl || generatedDoc || generatedImageUrl) && (
            <div className="nexora-glass-card mt-5 w-full rounded-2xl p-4 space-y-3">
              {pendingActionUrl && (
                <a
                  data-testid="sky-open-link"
                  href={pendingActionUrl.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="nexora-accent-button inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl text-xs font-semibold"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open {pendingActionUrl.label}</span>
                </a>
              )}
              {generatedDoc && (
                <button
                  type="button"
                  onClick={handleDownloadDocument}
                  className="nexora-glass-pill inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl text-xs font-semibold text-[#F1DDE0]"
                >
                  <Download className="h-3.5 w-3.5 text-[#D28B96]" />
                  <span>Download {generatedDoc.filename}</span>
                </button>
              )}
              {generatedImageUrl && (
                <img
                  src={generatedImageUrl}
                  alt="Generated by NEXORA SKY"
                  className="w-full rounded-xl object-cover border border-[#D28B96]/25"
                />
              )}
            </div>
          )}

          {errorMessage && (
            <p role="alert" className="mt-4 text-xs leading-relaxed text-[#D28B96]">
              {errorMessage}
            </p>
          )}

          {isIpadBrowser() && (
            <p className="mt-6 text-[11px] leading-relaxed text-[#D28B96]/70">
              On iPadOS, voice commands and the live AI cursor operate inside NEXORA SKY (system-wide control is restricted by iPadOS).
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
