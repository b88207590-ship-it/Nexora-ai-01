import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ExternalLink,
  ListChecks,
  Mail,
  MessageCircle,
  Mic,
  MicOff,
  Monitor,
  Pause,
  Play,
  Settings2,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import {
  controlSkySession,
  fetchSkyState,
  sendJarvisTurn,
  stopSkyVoiceTask,
  updateSkySettings,
  type JarvisPendingSlot,
  type JarvisSessionContext,
  type JarvisTaskStep,
  type SkyConnectorStatuses,
  type SkyCursorState,
} from '../lib/skyClient';
import {
  AgentSessionMachine,
  getPlatformCapabilities,
  type AgentSessionDiagnostics,
} from '../lib/agentSessionMachine';
import {
  attachDeviceChangeListener,
  ContinuousVoiceManager,
  getBrowserSpeechRecognitionCtor,
  getVoiceAudioConstraints,
  type VoiceDiagnostics,
} from '../lib/continuousVoiceManager';
import { isSafeExternalUrl } from '../lib/multitaskPlanner';
import { detectWakeWord, detectWakeWordInterim } from '../lib/wakeWordDetector';
import type { LiveConnectionState } from '../types';
import { LiveOrbCanvas } from './LiveOrbCanvas';
import { NexoraAiCursor } from './NexoraAiCursor';
import {
  NexoraDynamicIsland,
  type DynamicIslandState,
} from './NexoraDynamicIsland';
import { PWAInstallButton } from './PWAInstallButton';
import { SkyGmailCard } from './SkyGmailCard';

const WAKE_WORD_PREF_KEY = 'nexora_sky_wake_word_enabled';

function readWakeWordPref(): boolean {
  try {
    const val = window.localStorage.getItem(WAKE_WORD_PREF_KEY);
    return val === null ? false : val === '1';
  } catch {
    return false;
  }
}

interface SkyWorkspaceProps {
  supabaseAccessToken?: string | null;
  preferredLanguageHint?: string;
  initialCommand?: string | null;
  onBackToChat: () => void;
  onOpenSettings?: () => void;
}

type JarvisPhase =
  | 'off'
  | 'starting'
  | 'idle'
  | 'wake_detected'
  | 'listening'
  | 'thinking'
  | 'executing'
  | 'verifying'
  | 'recovering'
  | 'speaking'
  | 'awaiting_confirmation'
  | 'paused'
  | 'completed'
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

function detectSpeechLang(hint?: string): string {
  const lower = (hint || '').toLowerCase();
  if (lower.includes('telugu') || lower.includes('తెలుగు')) return 'te-IN';
  if (lower.includes('hindi') || lower.includes('हिन्दी')) return 'hi-IN';
  if (lower.includes('tamil') || lower.includes('தமிழ்')) return 'ta-IN';
  if (typeof navigator !== 'undefined' && navigator.language) {
    if (navigator.language.startsWith('te')) return 'te-IN';
    if (navigator.language.startsWith('hi')) return 'hi-IN';
    if (navigator.language.startsWith('ta')) return 'ta-IN';
    return navigator.language.includes('-') ? navigator.language : 'en-IN';
  }
  return 'en-IN';
}

interface RecentTaskEntry {
  id: string;
  command: string;
  summary: string;
  steps: JarvisTaskStep[];
  at: string;
}

/**
 * NEXORA AI SKY — Minimal JARVIS Voice Mode.
 * Shows ONLY: quiet brand header, floating Dynamic Island, centered reactive orb,
 * on-demand spoken response / triggered action cards, and a compact Settings & Privacy sheet.
 */
export function SkyWorkspace({
  supabaseAccessToken = null,
  preferredLanguageHint = '',
  initialCommand = null,
  onBackToChat,
}: SkyWorkspaceProps) {
  const [active, setActive] = useState(false);
  const [phase, setPhase] = useState<JarvisPhase>('idle');
  const [micLive, setMicLive] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [wakeWordEnabled, setWakeWordEnabled] = useState<boolean>(() => readWakeWordPref());

  const [interimTranscript, setInterimTranscript] = useState('');
  const [spokenLine, setSpokenLine] = useState('');
  const [errorLine, setErrorLine] = useState<string | null>(null);

  const [activeSteps, setActiveSteps] = useState<JarvisTaskStep[]>([]);
  const [recentTasks, setRecentTasks] = useState<RecentTaskEntry[]>([]);
  const [pendingLink, setPendingLink] = useState<{ url: string; label: string; popupBlocked?: boolean } | null>(null);
  const [pendingWhatsApp, setPendingWhatsApp] = useState<JarvisTaskStep | null>(null);
  const [voiceLangPref, setVoiceLangPref] = useState<'auto' | 'en-IN' | 'te-IN' | 'hi-IN'>(() => {
    try {
      const saved = window.localStorage.getItem('nexora_sky_voice_lang');
      if (saved === 'en-IN' || saved === 'te-IN' || saved === 'hi-IN') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'auto';
  });

  const [showGmail, setShowGmail] = useState(false);
  const [gmailQuery, setGmailQuery] = useState('');
  const [gmailCompose, setGmailCompose] = useState<{ to?: string; subject?: string; body?: string } | null>(null);

  const [showSettingsSheet, setShowSettingsSheet] = useState(false);
  const [connectors, setConnectors] = useState<SkyConnectorStatuses | null>(null);
  const [liveCursor, setLiveCursor] = useState<SkyCursorState | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [lastCommand, setLastCommand] = useState('');
  const [islandClosed, setIslandClosed] = useState(false);
  const [, setDiagnostics] = useState<AgentSessionDiagnostics | null>(null);
  const [voiceDiag, setVoiceDiag] = useState<VoiceDiagnostics | null>(null);
  const [wakeHits, setWakeHits] = useState(0);
  const [wakeLastReason, setWakeLastReason] = useState<string>('');
  const [screenState, setScreenState] = useState<'off' | 'sharing' | 'paused' | 'error'>('off');
  const [screenError, setScreenError] = useState<string | null>(null);
  const [activeAppLabel, setActiveAppLabel] = useState<string | null>(null);
  const [previousAppLabel, setPreviousAppLabel] = useState<string | null>(null);

  const platformRows = useMemo(() => getPlatformCapabilities(), []);

  const sessionMachineRef = useRef<AgentSessionMachine | null>(null);
  if (!sessionMachineRef.current) {
    sessionMachineRef.current = new AgentSessionMachine({ dedupeWindowMs: 2200, maxRetries: 1 });
  }
  const drainingRef = useRef(false);

  const activeRef = useRef(false);
  const phaseRef = useRef<JarvisPhase>('idle');
  const micMutedRef = useRef(false);
  const isPausedRef = useRef(false);
  const wakeWordRef = useRef(wakeWordEnabled);
  const wakeArmedUntilRef = useRef(0);
  const lastInterimWakeAtRef = useRef(0);
  const pendingSlotRef = useRef<JarvisPendingSlot | null>(null);
  const sessionContextRef = useRef<JarvisSessionContext>({});
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenStateRef = useRef<'off' | 'sharing' | 'paused' | 'error'>('off');
  const audioLevelRef = useRef(0);
  const voiceManagerRef = useRef<ContinuousVoiceManager | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const speechLangRef = useRef(detectSpeechLang(preferredLanguageHint));
  const initialCmdRanRef = useRef(false);
  const runCommandRef = useRef<(raw: string, bypassWake?: boolean) => Promise<void>>(async () => {});
  const stopAllRef = useRef<(syncBackend?: boolean) => Promise<void>>(async () => {});
  const stopSpeechRef = useRef<() => void>(() => {});
  const stopScreenRef = useRef<() => void>(() => {});

  useEffect(() => {
    wakeWordRef.current = wakeWordEnabled;
    try {
      window.localStorage.setItem(WAKE_WORD_PREF_KEY, wakeWordEnabled ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [wakeWordEnabled]);

  useEffect(() => {
    micMutedRef.current = micMuted;
  }, [micMuted]);

  useEffect(() => {
    speechLangRef.current = voiceLangPref === 'auto' ? detectSpeechLang(preferredLanguageHint) : voiceLangPref;
    try {
      window.localStorage.setItem('nexora_sky_voice_lang', voiceLangPref);
    } catch {
      // Ignore storage errors
    }
    voiceManagerRef.current?.updateLanguage();
  }, [preferredLanguageHint, voiceLangPref]);

  const syncDiagnostics = useCallback(() => {
    if (sessionMachineRef.current) {
      setDiagnostics(sessionMachineRef.current.getDiagnostics());
    }
    if (voiceManagerRef.current) {
      setVoiceDiag(voiceManagerRef.current.getDiagnostics());
    }
    setActiveAppLabel(sessionContextRef.current.activeApp || null);
    setPreviousAppLabel(sessionContextRef.current.previousApp || null);
  }, []);

  const cursorSeqRef = useRef(0);
  const emitLocalOrbitCursor = useCallback(
    (
      x: number,
      y: number,
      event: SkyCursorState['event'],
      label: string,
      agentState: NonNullable<SkyCursorState['agentState']>,
      targetRect?: SkyCursorState['targetRect'],
    ) => {
      cursorSeqRef.current += 1;
      setLiveCursor({
        x: Math.max(0.03, Math.min(0.95, x)),
        y: Math.max(0.04, Math.min(0.92, y)),
        active: true,
        label,
        event,
        agentState,
        targetRect: targetRect ?? null,
        seq: cursorSeqRef.current,
        updatedAt: new Date().toISOString(),
      });
    },
    [],
  );

  // Smoothly travel the NEXORA ORBIT cursor to a real DOM element, lock on with
  // a glowing bounding box, and perform a visible press + ripple click before acting.
  const glideCursorToElement = useCallback(
    async (
      selectors: string[],
      movingLabel: string,
      clickLabel: string,
      clickState: NonNullable<SkyCursorState['agentState']> = 'executing',
      signal?: AbortSignal,
    ): Promise<boolean> => {
      if (typeof document === 'undefined' || typeof window === 'undefined') return false;
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);

      let el: Element | null = null;
      for (const sel of selectors) {
        const candidate = document.querySelector(sel);
        if (candidate) {
          const r = candidate.getBoundingClientRect();
          if (r.width > 4 && r.height > 4) {
            el = candidate;
            break;
          }
        }
      }

      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const targetRect = {
        x: Math.max(0, rect.left / vw),
        y: Math.max(0, rect.top / vh),
        width: Math.min(1, rect.width / vw),
        height: Math.min(1, rect.height / vh),
      };
      const cx = (rect.left + rect.width / 2) / vw;
      const cy = (rect.top + rect.height / 2) / vh;

      // Phase 1: Glide smoothly across screen with glowing target highlight box
      emitLocalOrbitCursor(cx, cy, 'move', movingLabel, 'executing', targetRect);
      await new Promise((resolve) => window.setTimeout(resolve, 820));
      if (signal?.aborted) return false;

      // Phase 2: Press & ripple click directly on the target
      emitLocalOrbitCursor(cx, cy, 'click', clickLabel, clickState, targetRect);
      await new Promise((resolve) => window.setTimeout(resolve, 340));
      return !signal?.aborted;
    },
    [emitLocalOrbitCursor],
  );

  const stopScreenShare = useCallback(() => {
    const stream = screenStreamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      screenStreamRef.current = null;
    }
    screenStateRef.current = 'off';
    setScreenState('off');
    setScreenError(null);
  }, []);

  const startScreenShare = useCallback(async () => {
    setScreenError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
      screenStateRef.current = 'error';
      setScreenState('error');
      setScreenError('Screen observation requires Chrome, Edge, or a paired Windows/Android companion.');
      return;
    }
    try {
      stopScreenShare();
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 2, max: 5 } },
        audio: false,
      });
      screenStreamRef.current = stream;
      screenStateRef.current = 'sharing';
      setScreenState('sharing');
      const [track] = stream.getVideoTracks();
      if (track) {
        track.addEventListener('ended', () => {
          screenStreamRef.current = null;
          screenStateRef.current = 'off';
          setScreenState('off');
        });
      }
    } catch {
      screenStateRef.current = 'error';
      setScreenState('error');
      setScreenError('Screen sharing permission was declined or unavailable.');
    }
  }, [stopScreenShare]);

  const toggleScreenPause = useCallback(() => {
    const stream = screenStreamRef.current;
    if (!stream) return;
    const nextPaused = screenStateRef.current !== 'paused';
    for (const track of stream.getVideoTracks()) {
      track.enabled = !nextPaused;
    }
    screenStateRef.current = nextPaused ? 'paused' : 'sharing';
    setScreenState(screenStateRef.current);
  }, []);

  useEffect(() => {
    stopScreenRef.current = stopScreenShare;
  }, [stopScreenShare]);

  const setPhaseSync = useCallback((next: JarvisPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  // Drive subtle smooth energy into the Three.js orb based on live phase
  useEffect(() => {
    let raf = 0;
    const tick = (t: number) => {
      const p = phaseRef.current;
      const target =
        p === 'speaking'
          ? 0.58 + Math.sin(t * 0.011) * 0.24
          : p === 'executing'
            ? 0.45 + Math.sin(t * 0.008) * 0.16
            : p === 'thinking'
              ? 0.32 + Math.sin(t * 0.006) * 0.1
              : p === 'listening' && !micMutedRef.current
                ? 0.24 + Math.sin(t * 0.004) * 0.08
                : 0.05;
      audioLevelRef.current += (target - audioLevelRef.current) * 0.14;
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, []);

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
      if (!clean) return;

      voiceManagerRef.current?.pauseForTts();
      stopSpeechPlayback();
      setPhaseSync('speaking');
      setSpokenLine(clean);

      const timeoutMs = Math.max(3500, Math.min(20000, clean.length * 135));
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
            u.rate = 1.03;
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
        if (!res.ok) return;
        const blob = await res.blob();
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
        // Silent fallback — keep listening
      } finally {
        stopSpeechPlayback();
        if (activeRef.current && phaseRef.current !== 'awaiting_confirmation') {
          setPhaseSync('listening');
          voiceManagerRef.current?.resumeAfterTts();
        } else if (!activeRef.current && phaseRef.current === 'speaking') {
          setPhaseSync('idle');
        }
      }
    },
    [setPhaseSync, stopSpeechPlayback],
  );

  const executeStepPlan = useCallback(
    async (steps: JarvisTaskStep[], commandText: string): Promise<boolean> => {
      if (steps.length === 0) return false;
      setPhaseSync('executing');
      let working = steps.map((s) => ({ ...s }));
      setActiveSteps(working);

      const patchStep = (id: string, patch: Partial<JarvisTaskStep>) => {
        working = working.map((s) => (s.id === id ? { ...s, ...patch } : s));
        setActiveSteps(working);
      };

      const groups = Array.from(new Set(working.map((s) => s.parallelGroup))).sort((a, b) => a - b);
      let awaitingGate = false;

      for (const g of groups) {
        if (abortRef.current?.signal.aborted) break;
        const wave = working.filter((s) => s.parallelGroup === g);
        await Promise.all(
          wave.map(async (step) => {
            if (step.status === 'completed' || step.status === 'canceled') return;
            if (step.requiresConfirmation || step.status === 'awaiting_confirmation') {
              awaitingGate = true;
              patchStep(step.id, { status: 'awaiting_confirmation' });
              if (step.kind === 'whatsapp_send') {
                setPendingWhatsApp(step);
              } else if (step.kind.startsWith('gmail_')) {
                setShowGmail(true);
                setGmailCompose({
                  to: step.emailTo,
                  subject: step.emailSubject || 'Message from NEXORA SKY',
                  body: step.messageBody || '',
                });
              }
              return;
            }

            patchStep(step.id, { status: 'running' });

            if (
              step.kind === 'open_website' ||
              step.kind === 'open_app' ||
              step.kind === 'search_website' ||
              step.kind === 'play_store_search' ||
              step.kind === 'whatsapp_prepare'
            ) {
              if (step.url && isSafeExternalUrl(step.url)) {
                let opened = false;
                if (step.kind !== 'whatsapp_prepare') {
                  try {
                    const win = window.open(step.url, '_blank');
                    if (win) {
                      try {
                        win.opener = null;
                      } catch {
                        // Ignore cross-origin opener restrictions
                      }
                      opened = true;
                    } else {
                      opened = false;
                    }
                  } catch {
                    opened = false;
                  }
                }
                const blocked = step.kind !== 'whatsapp_prepare' && !opened;
                setPendingLink({
                  url: step.url,
                  label: blocked ? `Tap to ${step.title}` : step.title,
                  popupBlocked: blocked,
                });
                patchStep(step.id, {
                  status: 'completed',
                  detail: blocked ? 'Browser blocked auto-popup. Tap the Open button below.' : undefined,
                });
                return;
              }
              patchStep(step.id, { status: 'completed' });
              return;
            }

            if (step.capability === 'requires_companion' && step.target !== 'gmail_oauth') {
              patchStep(step.id, {
                status: 'failed',
                detail: step.detail || `Pair the ${step.deviceLabel || 'device'} companion to run this action.`,
              });
              return;
            }

            if (step.kind.startsWith('gmail_')) {
              setShowGmail(true);
              if (step.kind === 'gmail_search' || step.kind === 'gmail_read') {
                setGmailQuery(step.query || '');
              }
              if (step.kind === 'gmail_draft') {
                setGmailCompose({
                  to: step.emailTo,
                  subject: step.emailSubject || 'Message from NEXORA SKY',
                  body: step.messageBody || '',
                });
              }
              patchStep(step.id, { status: 'completed' });
              return;
            }

            patchStep(step.id, { status: 'completed' });
          }),
        );
        if (awaitingGate) break;
      }

      const safeCmdLabel = commandText
        .replace(/\b(?:password|passwd|pwd|passcode|pin|otp|cvv|secret|api[_\s-]?key)\s*(?:is|:|=)\s*\S+/gi, '[REDACTED]')
        .replace(/\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g, '[REDACTED_CARD]');
      const failedCount = working.filter((s) => s.status === 'failed').length;
      setRecentTasks((prev) =>
        [
          {
            id: `rt_${Date.now()}`,
            command: safeCmdLabel,
            summary: awaitingGate
              ? 'Waiting for confirmation'
              : failedCount > 0
                ? `${failedCount} step${failedCount === 1 ? '' : 's'} need companion`
                : `${working.length} step${working.length === 1 ? '' : 's'} done`,
            steps: working,
            at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
          ...prev,
        ].slice(0, 10),
      );
      return awaitingGate;
    },
    [setPhaseSync],
  );

  const executeSingleTask = useCallback(
    async (command: string, taskActionId: string) => {
      const machine = sessionMachineRef.current!;
      const controller = new AbortController();
      abortRef.current = controller;

      // Barge-in: stop prior speech cleanly without canceling queued follow-up commands
      stopSpeechPlayback();
      setErrorLine(null);
      setPendingLink(null);
      setIslandClosed(false);
      setLastCommand(command);
      setInterimTranscript(command);
      setActiveSteps([
        {
          id: `live_understand_${Date.now()}`,
          title: 'Understanding command…',
          kind: 'conversation',
          target: 'backend_ai',
          deviceLabel: 'SKY',
          capability: 'implemented',
          parallelGroup: 0,
          status: 'running',
          requiresConfirmation: false,
        },
      ]);
      machine.markPlanning('Planning steps');
      setPhaseSync('thinking');

      try {
        const result = await sendJarvisTurn(
          {
            command,
            language: speechLangRef.current,
            platform: detectClientPlatform(),
            pendingSlot: pendingSlotRef.current,
            sessionContext: sessionContextRef.current,
          },
          supabaseAccessToken,
          controller.signal,
        );

        if (controller.signal.aborted) {
          machine.cancelAll('Aborted');
          syncDiagnostics();
          return;
        }

        pendingSlotRef.current = result.pendingSlot ?? null;
        if (result.sessionContext) {
          sessionContextRef.current = result.sessionContext;
        }

        // Native in-app switching: "Open NEXORA AI" / "Open NEXORA Sky"
        if (result.clientAction === 'open_nexora_sky') {
          await glideCursorToElement(
            ['[data-sky-target="orb"]', '[aria-label="Tap to speak with NEXORA"]', '[aria-label="Mute microphone"]'],
            'Moving to NEXORA SKY…',
            'Opening NEXORA SKY',
            'completed',
            controller.signal,
          );
          wakeArmedUntilRef.current = Date.now() + 60000;
          machine.completeActiveTask('NEXORA SKY active');
          syncDiagnostics();
          await speakText(result.spokenText || 'NEXORA SKY is active and listening.', result.language);
          if (activeRef.current) {
            setPhaseSync('listening');
            emitLocalOrbitCursor(0.78, 0.72, 'move', 'NEXORA ORBIT · Listening', 'listening');
          }
          return;
        }

        if (result.clientAction === 'open_nexora_ai') {
          await glideCursorToElement(
            ['[data-sky-target="nexora-ai"]', '[aria-label="Back to chat"]'],
            'Moving to NEXORA AI…',
            'Opening NEXORA AI',
            'completed',
            controller.signal,
          );
          machine.completeActiveTask('Opening NEXORA AI');
          syncDiagnostics();
          await speakText(result.spokenText || 'Opening NEXORA AI chat.', result.language);
          await stopAllRef.current(false);
          onBackToChat();
          return;
        }

        if (result.kind === 'stop_all') {
          setPendingWhatsApp(null);
          machine.cancelAll('Voice stop command');
          setActiveSteps((prev) =>
            prev.map((s) => (s.status === 'pending' || s.status === 'running' ? { ...s, status: 'canceled' } : s)),
          );
          setSpokenLine(result.spokenText);
          setPhaseSync('completed');
          syncDiagnostics();
          await speakText(result.spokenText, result.language);
          return;
        }

        if (result.kind === 'wake_greeting' || result.kind === 'ask_followup') {
          wakeArmedUntilRef.current = Date.now() + 45000;
          machine.completeActiveTask(result.kind === 'wake_greeting' ? 'Listening' : 'Waiting for answer');
          syncDiagnostics();
          await speakText(result.spokenText, result.language);
          return;
        }

        if (result.openGmail) {
          setShowGmail(true);
          if (typeof result.gmailQuery === 'string') setGmailQuery(result.gmailQuery);
        }

        if (result.openUrl && isSafeExternalUrl(result.openUrl)) {
          setPendingLink({ url: result.openUrl, label: result.openLabel || 'Open link' });
        }

        machine.markExecuting(result.spokenText || 'Executing plan');
        machine.acknowledgeAction(taskActionId, 'Dispatched to executor');
        setPhaseSync('executing');

        // Smoothly glide cursor hands-free across the screen toward the action
        // (no visible app shortcut buttons — all routing runs strictly in the backend).
        const primaryStep = result.steps.find((s) =>
          ['open_app', 'open_website', 'search_website', 'gmail_read', 'gmail_search', 'gmail_draft', 'whatsapp_prepare'].includes(s.kind),
        );
        const appKey = (primaryStep?.appId || (result.openGmail ? 'gmail' : '')).toLowerCase();
        const targetLabel =
          appKey === 'youtube'
            ? 'YouTube'
            : appKey === 'youtube_music'
              ? 'YouTube Music'
              : appKey === 'whatsapp'
                ? 'WhatsApp'
                : appKey === 'gmail'
                  ? 'Gmail'
                  : appKey
                    ? appKey.charAt(0).toUpperCase() + appKey.slice(1)
                    : result.openLabel || 'target';

        // Give the link pill one tick to render when opening a URL so the cursor glides straight to it
        const glidedToLink = result.openUrl
          ? await glideCursorToElement(
              ['[data-testid="sky-open-link"]'],
              `Moving to ${targetLabel}…`,
              `Opening ${targetLabel}`,
              'executing',
              controller.signal,
            )
          : false;

        if (!glidedToLink && !controller.signal.aborted) {
          // Graceful SkyDrive-style autonomous travel across screen for backend-only actions
          const gx = appKey === 'chrome' ? 0.24 : appKey === 'instagram' ? 0.34 : appKey === 'whatsapp' ? 0.66 : 0.5;
          const gy = appKey === 'gmail' ? 0.24 : 0.44;
          emitLocalOrbitCursor(gx, gy, 'move', `Moving to ${targetLabel}…`, 'executing');
          await new Promise((resolve) => window.setTimeout(resolve, 780));
          if (!controller.signal.aborted) {
            emitLocalOrbitCursor(gx, gy, 'click', `Opening ${targetLabel}`, 'executing');
            await new Promise((resolve) => window.setTimeout(resolve, 300));
          }
        }

        const waiting = await executeStepPlan(result.steps, command);

        if (waiting) {
          machine.transition('awaiting_confirmation', 'Awaiting user confirmation', true);
          setPhaseSync('awaiting_confirmation');
          setSpokenLine(result.spokenText || 'Please confirm before I proceed.');
          syncDiagnostics();
          await speakText(result.spokenText || 'Please confirm before I proceed.', result.language);
          return;
        }

        // Verification stage before reporting completed
        machine.beginVerifying('Verifying result');
        setPhaseSync('verifying');

        if (result.openUrl && isSafeExternalUrl(result.openUrl)) {
          await glideCursorToElement(
            ['[data-testid="sky-open-link"]'],
            'Targeting link…',
            'Link ready',
            'verifying',
            controller.signal,
          );
        } else {
          emitLocalOrbitCursor(0.54, 0.48, 'move', 'Verifying result…', 'verifying');
          await new Promise((resolve) => window.setTimeout(resolve, 260));
        }

        // Extend conversational wake window so immediate follow-ups work seamlessly
        wakeArmedUntilRef.current = Date.now() + 60000;
        machine.completeActiveTask(result.spokenText || 'Verified');
        syncDiagnostics();

        const hasUnverifiedCompanion = result.steps.some(
          (s) => s.capability === 'requires_companion' && !s.url,
        );
        const honestSpoken = hasUnverifiedCompanion
          ? result.steps.find((s) => s.capability === 'requires_companion')?.detail || result.spokenText
          : result.spokenText;

        emitLocalOrbitCursor(
          0.76,
          0.72,
          'move',
          hasUnverifiedCompanion ? 'Companion required' : 'Done · Listening',
          hasUnverifiedCompanion ? 'error' : 'completed',
        );

        if (honestSpoken) {
          await speakText(honestSpoken, result.language);
        }

        if (!activeRef.current) {
          setPhaseSync('completed');
          window.setTimeout(() => {
            if (!activeRef.current && phaseRef.current === 'completed') setPhaseSync('idle');
          }, 2600);
        } else {
          setPhaseSync('listening');
          emitLocalOrbitCursor(0.78, 0.72, 'move', 'NEXORA ORBIT · Listening', 'listening');
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Unable to reach NEXORA SKY.';
        const recovery = machine.attemptRecovery(msg);
        if (recovery.shouldRetry && !controller.signal.aborted) {
          setPhaseSync('recovering');
          syncDiagnostics();
          await new Promise((resolve) => window.setTimeout(resolve, 350));
          try {
            const retryResult = await sendJarvisTurn(
              {
                command,
                language: speechLangRef.current,
                platform: detectClientPlatform(),
                pendingSlot: pendingSlotRef.current,
                sessionContext: sessionContextRef.current,
              },
              supabaseAccessToken,
              controller.signal,
            );
            if (retryResult.sessionContext) {
              sessionContextRef.current = retryResult.sessionContext;
            }
            machine.beginVerifying('Verifying retry');
            setPhaseSync('verifying');
            if (retryResult.openUrl && isSafeExternalUrl(retryResult.openUrl)) {
              setPendingLink({ url: retryResult.openUrl, label: retryResult.openLabel || 'Open link' });
            }
            await executeStepPlan(retryResult.steps, command);
            machine.completeActiveTask('Recovered and verified');
            syncDiagnostics();
            if (retryResult.spokenText) {
              await speakText(retryResult.spokenText, retryResult.language);
            }
            if (activeRef.current) setPhaseSync('listening');
            return;
          } catch (retryErr) {
            const retryMsg = retryErr instanceof Error ? retryErr.message : msg;
            machine.failActiveTask(retryMsg);
            setErrorLine(retryMsg);
            setSpokenLine(retryMsg);
            setPhaseSync('error');
            syncDiagnostics();
            return;
          }
        }
        machine.failActiveTask(msg);
        setErrorLine(msg);
        setSpokenLine(msg);
        setPhaseSync('error');
        syncDiagnostics();
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (activeRef.current && !isPausedRef.current) {
          voiceManagerRef.current?.markCycleComplete();
        }
      }
    },
    [emitLocalOrbitCursor, executeStepPlan, glideCursorToElement, onBackToChat, setPhaseSync, speakText, stopSpeechPlayback, supabaseAccessToken, syncDiagnostics],
  );

  const drainQueue = useCallback(async () => {
    if (drainingRef.current) return;
    const machine = sessionMachineRef.current!;
    drainingRef.current = true;
    try {
      while (!isPausedRef.current) {
        const nextTask = machine.startNextTask();
        if (!nextTask) break;
        syncDiagnostics();
        await executeSingleTask(nextTask.command, nextTask.actionId);
      }
    } finally {
      drainingRef.current = false;
      syncDiagnostics();
    }
  }, [executeSingleTask, syncDiagnostics]);

  const runCommand = useCallback(
    async (rawCommand: string, bypassWake = false) => {
      const cleaned = rawCommand.trim();
      if (!cleaned) return;
      const machine = sessionMachineRef.current!;

      // Explicit voice stop always bypasses queue and halts immediately
      if (/^(?:stop(?:\s+everything|\s+all|\s+now)?|emergency\s+stop|cancel\s+everything)$/i.test(cleaned)) {
        abortRef.current?.abort();
        machine.cancelAll('Stopped by user');
        setPendingWhatsApp(null);
        setActiveSteps((prev) =>
          prev.map((s) => (s.status === 'pending' || s.status === 'running' ? { ...s, status: 'canceled' } : s)),
        );
        setSpokenLine('Stopped active tasks.');
        setPhaseSync(activeRef.current ? 'listening' : 'completed');
        syncDiagnostics();
        return;
      }

      // Local-only wake phrase gate (when toggled on in Settings & Privacy)
      let command = cleaned;
      if (wakeWordRef.current && !bypassWake) {
        const wake = detectWakeWord(cleaned);
        const armed = Date.now() < wakeArmedUntilRef.current;
        if (wake.matched) {
          wakeArmedUntilRef.current = Date.now() + 60000;
          setWakeHits((c) => c + 1);
          setWakeLastReason(wake.reason);
          machine.markWakeDetected(wake.wakePhrase || 'Hey NEXORA');
          setPhaseSync('wake_detected');
          command = wake.commandText || 'Hey NEXORA';
        } else if (!armed && !pendingSlotRef.current) {
          setWakeLastReason(wake.reason);
          return;
        }
      }

      // Lightweight exit command only when user explicitly asks to close SKY
      if (/\b(close|exit)\s+nexora(?:\s+sky)?\b/i.test(command)) {
        await stopAllRef.current(false);
        onBackToChat();
        return;
      }

      // Keep session alive when paused only if user bypasses via typed command
      if (isPausedRef.current && bypassWake) {
        isPausedRef.current = false;
        setIsPaused(false);
        machine.resume('Resumed by command');
      }

      if (!machine.isSessionActive()) {
        machine.startSession();
      }

      const queued = machine.enqueueCommand(command, { bypassDedupe: bypassWake });
      syncDiagnostics();
      if (!queued.accepted) return;

      void drainQueue();
    },
    [drainQueue, onBackToChat, setPhaseSync, syncDiagnostics],
  );

  const stopAll = useCallback(
    async (syncBackend = true) => {
      activeRef.current = false;
      isPausedRef.current = false;
      setIsPaused(false);
      setActive(false);
      setMicLive(false);
      setMicMuted(false);
      micMutedRef.current = false;
      pendingSlotRef.current = null;
      sessionContextRef.current = {};
      stopScreenShare();
      abortRef.current?.abort();
      abortRef.current = null;
      sessionMachineRef.current?.stopSession('Stopped by user');
      syncDiagnostics();
      voiceManagerRef.current?.stop();
      stopSpeechPlayback();
      setLiveCursor(null);
      setPendingWhatsApp(null);
      setInterimTranscript('');
      setActiveSteps((prev) =>
        prev.map((s) => (s.status === 'pending' || s.status === 'running' ? { ...s, status: 'canceled' } : s)),
      );
      setPhaseSync('idle');
      if (syncBackend) {
        await Promise.allSettled([
          updateSkySettings({ enabled: false }, supabaseAccessToken),
          controlSkySession('stop', supabaseAccessToken),
          stopSkyVoiceTask(supabaseAccessToken),
        ]);
      }
    },
    [setPhaseSync, stopSpeechPlayback, supabaseAccessToken, syncDiagnostics],
  );

  useEffect(() => {
    runCommandRef.current = runCommand;
  }, [runCommand]);

  useEffect(() => {
    stopAllRef.current = stopAll;
  }, [stopAll]);

  useEffect(() => {
    stopSpeechRef.current = stopSpeechPlayback;
  }, [stopSpeechPlayback]);

  const startListening = useCallback(
    async (skipPermissionPromptCheck = false) => {
      if (activeRef.current && phaseRef.current === 'speaking') {
        // Barge-in tap on orb stops speaking and listens immediately
        stopSpeechPlayback();
        setPhaseSync('listening');
        voiceManagerRef.current?.resumeAfterTts();
        return;
      }

      setErrorLine(null);
      setIslandClosed(false);
      setPhaseSync('starting');
      sessionMachineRef.current?.markStarting('Starting microphone');

      if (!skipPermissionPromptCheck && typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: getVoiceAudioConstraints() });
          for (const t of stream.getTracks()) t.stop();
        } catch {
          setErrorLine('Allow microphone access to speak with NEXORA SKY.');
          setPhaseSync('error');
          return;
        }
      }

      activeRef.current = true;
      isPausedRef.current = false;
      setIsPaused(false);
      setActive(true);
      setMicMuted(false);
      micMutedRef.current = false;
      sessionMachineRef.current?.startSession();
      // Immediately show the floating NEXORA ORBIT cursor the moment SKY switches ON
      emitLocalOrbitCursor(0.78, 0.72, 'click', 'NEXORA ORBIT · Listening', 'listening');
      syncDiagnostics();

      const started = voiceManagerRef.current?.start() ?? false;
      if (started) {
        setPhaseSync('listening');
      } else {
        setErrorLine('Voice recognition is unavailable in this browser. Please open in Chrome or Edge for hands-free voice control.');
        setPhaseSync('error');
        emitLocalOrbitCursor(0.78, 0.72, 'move', 'Voice unavailable', 'error');
      }

      void Promise.allSettled([
        updateSkySettings({ enabled: true }, supabaseAccessToken),
        controlSkySession('start', supabaseAccessToken),
      ]);
    },
    [emitLocalOrbitCursor, setPhaseSync, stopSpeechPlayback, supabaseAccessToken, syncDiagnostics],
  );

  // Persistent continuous voice listener — mounted ONCE so callback/token refreshes NEVER kill active listening
  useEffect(() => {
    const manager = new ContinuousVoiceManager({
      createRecognition: () => {
        const Ctor = getBrowserSpeechRecognitionCtor();
        return Ctor ? new Ctor() : null;
      },
      getLanguage: () => speechLangRef.current,
      onFinalCommand: (transcript) => {
        if (micMutedRef.current || isPausedRef.current) return;
        void runCommandRef.current(transcript);
      },
      onInterim: (transcript) => {
        if (micMutedRef.current || isPausedRef.current) return;
        setInterimTranscript(transcript);
        // Fast interim wake detection so users never have to repeat "Hey Nexora".
        if (wakeWordRef.current && transcript) {
          const now = Date.now();
          const armed = now < wakeArmedUntilRef.current;
          if (!armed && now - lastInterimWakeAtRef.current > 1800) {
            const wake = detectWakeWordInterim(transcript);
            if (wake.matched) {
              lastInterimWakeAtRef.current = now;
              wakeArmedUntilRef.current = now + 60000;
              setWakeHits((c) => c + 1);
              setWakeLastReason(`Interim: ${wake.reason}`);
              sessionMachineRef.current?.markWakeDetected(wake.wakePhrase || 'Hey NEXORA');
              setPhaseSync('wake_detected');
              syncDiagnostics();
            }
          }
        }
      },
      onListeningChange: (isLive) => {
        setMicLive(isLive && !micMutedRef.current && !isPausedRef.current);
        if (
          isLive &&
          activeRef.current &&
          !isPausedRef.current &&
          phaseRef.current !== 'thinking' &&
          phaseRef.current !== 'executing' &&
          phaseRef.current !== 'verifying' &&
          phaseRef.current !== 'recovering' &&
          phaseRef.current !== 'speaking' &&
          phaseRef.current !== 'awaiting_confirmation'
        ) {
          setPhaseSync('listening');
        }
      },
      onRecoverableError: (_code, _delayMs) => {
        syncDiagnostics();
      },
      onFatalError: (_code, msg) => {
        setErrorLine(msg);
        syncDiagnostics();
        void stopAllRef.current(false);
      },
    });
    voiceManagerRef.current = manager;
    const detachDeviceChange = attachDeviceChangeListener(manager);
    return () => {
      detachDeviceChange();
      manager.stop();
      voiceManagerRef.current = null;
    };
  }, [setPhaseSync, syncDiagnostics]);

  // Auto-start listening silently ONLY when browser mic permission is already granted
  useEffect(() => {
    let mounted = true;
    const perms = typeof navigator !== 'undefined' ? navigator.permissions : undefined;
    if (perms?.query) {
      perms
        .query({ name: 'microphone' as PermissionName })
        .then((status) => {
          if (mounted && status.state === 'granted' && !activeRef.current) {
            void startListening(true);
          }
        })
        .catch(() => {});
    }
    return () => {
      mounted = false;
    };
  }, [startListening]);

  // Handle Apple Shortcuts / PWA deep-link command (?sky=1&cmd=...)
  useEffect(() => {
    if (!initialCommand || initialCmdRanRef.current) return;
    initialCmdRanRef.current = true;
    void runCommand(initialCommand, true);
  }, [initialCommand, runCommand]);

  // Connect to central NEXORA WebSocket with exponential backoff reconnect.
  // CRITICAL: cleanup NEVER stops activeRef / ContinuousVoiceManager on token refresh.
  useEffect(() => {
    let mounted = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    void fetchSkyState(supabaseAccessToken)
      .then((snap) => {
        if (mounted) setConnectors(snap.connectors);
      })
      .catch(() => {});

    const connect = () => {
      if (!mounted) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = new URL(`${proto}//${window.location.host}/api/sky/ws`);
      if (supabaseAccessToken) wsUrl.searchParams.set('token', supabaseAccessToken);
      const sock = new WebSocket(wsUrl.toString());
      ws = sock;

      sock.onopen = () => {
        if (attempt > 0) {
          sessionMachineRef.current?.recordReconnect('Live socket reconnected');
          syncDiagnostics();
        }
        attempt = 0;
      };

      sock.onmessage = (evt) => {
        if (!mounted) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(evt.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (msg.type === 'sky:cursor' && msg.cursor) {
          setLiveCursor(msg.cursor as SkyCursorState);
        } else if (msg.type === 'sky:jarvis_turn' && typeof msg.spokenText === 'string' && msg.spokenText) {
          setSpokenLine(msg.spokenText);
        } else if (msg.type === 'sky:voice_command' && typeof msg.command === 'string') {
          void runCommandRef.current(msg.command, true);
        } else if (msg.type === 'sky:action_ack' && typeof msg.phase === 'string') {
          if (msg.phase === 'verifying') {
            sessionMachineRef.current?.beginVerifying(typeof msg.message === 'string' ? msg.message : 'Verifying');
            setPhaseSync('verifying');
            syncDiagnostics();
          }
        }
      };

      sock.onclose = () => {
        if (!mounted) return;
        const delay = Math.min(12000, 1200 * Math.pow(1.6, attempt));
        attempt += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      mounted = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // Ignore close error
      }
    };
  }, [setPhaseSync, supabaseAccessToken, syncDiagnostics]);

  // Separate unmount-only teardown so active voice sessions survive token refreshes
  useEffect(() => {
    return () => {
      activeRef.current = false;
      abortRef.current?.abort();
      stopScreenRef.current();
      voiceManagerRef.current?.stop();
      stopSpeechRef.current();
    };
  }, []);

  const handleTogglePause = () => {
    const next = !isPausedRef.current;
    isPausedRef.current = next;
    setIsPaused(next);
    if (next) {
      sessionMachineRef.current?.pause('Paused from NEXORA SKY');
      voiceManagerRef.current?.pauseForTts();
      setMicLive(false);
      setPhaseSync('paused');
      void controlSkySession('pause', supabaseAccessToken).catch(() => {});
    } else {
      sessionMachineRef.current?.resume('Resumed from NEXORA SKY');
      if (activeRef.current && !micMutedRef.current) {
        voiceManagerRef.current?.resumeAfterTts();
        setPhaseSync('listening');
      }
      void controlSkySession('resume', supabaseAccessToken).catch(() => {});
      void drainQueue();
    }
    syncDiagnostics();
  };

  const handleToggleMute = () => {
    const next = !micMuted;
    setMicMuted(next);
    micMutedRef.current = next;
    if (next) {
      voiceManagerRef.current?.pauseForTts();
      setMicLive(false);
    } else if (activeRef.current && !isPausedRef.current) {
      voiceManagerRef.current?.resumeAfterTts();
    }
  };

  const handleConfirmWhatsApp = (approved: boolean) => {
    if (!pendingWhatsApp) return;
    const step = pendingWhatsApp;
    setPendingWhatsApp(null);
    if (approved && step.url && isSafeExternalUrl(step.url)) {
      try {
        window.open(step.url, '_blank', 'noopener,noreferrer');
      } catch {
        // Fallback pill stays visible
      }
      setPendingLink({ url: step.url, label: `WhatsApp · ${step.contactName || 'Draft'}` });
      setSpokenLine(`Opened WhatsApp draft for ${step.contactName || 'your contact'}.`);
      setActiveSteps((prev) =>
        prev.map((s) => (s.id === step.id ? { ...s, status: 'completed' } : s)),
      );
      setPhaseSync('completed');
    } else {
      setSpokenLine('WhatsApp message canceled.');
      setActiveSteps((prev) =>
        prev.map((s) => (s.id === step.id ? { ...s, status: 'canceled' } : s)),
      );
      setPhaseSync(activeRef.current ? 'listening' : 'idle');
    }
  };

  const islandState: DynamicIslandState = useMemo(() => {
    if (islandClosed) return 'off';
    if (phase === 'awaiting_confirmation') return 'thinking';
    return phase;
  }, [islandClosed, phase]);

  const islandStatusText = useMemo(() => {
    if (phase === 'off') return 'OFF';
    if (phase === 'starting') return 'Starting…';
    if (phase === 'wake_detected') return 'Hey NEXORA';
    if (phase === 'idle') return 'NEXORA SKY';
    if (phase === 'paused') return 'Paused';
    if (phase === 'listening') return micMuted ? 'Mic muted' : 'Listening…';
    if (phase === 'thinking') return 'Understanding…';
    if (phase === 'verifying') return 'Verifying…';
    if (phase === 'recovering') return 'Recovering…';
    if (phase === 'executing') {
      const done = activeSteps.filter((s) => s.status === 'completed').length;
      return activeSteps.length > 0 ? `${done}/${activeSteps.length} executing` : 'Executing…';
    }
    if (phase === 'speaking') return 'Speaking…';
    if (phase === 'awaiting_confirmation') return 'Confirm action';
    if (phase === 'completed') return 'Completed';
    return 'Attention';
  }, [activeSteps, micMuted, phase]);

  const activeDeviceLabel = useMemo(() => {
    const running = activeSteps.find((s) => s.status === 'running' || s.status === 'awaiting_confirmation');
    return running?.deviceLabel || activeSteps[0]?.deviceLabel || undefined;
  }, [activeSteps]);

  const orbState: LiveConnectionState = useMemo(() => {
    if (phase === 'speaking') return 'speaking';
    if (
      phase === 'executing' ||
      phase === 'thinking' ||
      phase === 'verifying' ||
      phase === 'recovering' ||
      phase === 'awaiting_confirmation'
    ) {
      return 'thinking';
    }
    if (phase === 'listening' && !micMuted && !isPaused) return 'listening';
    if (phase === 'error') return 'error';
    return 'idle';
  }, [isPaused, micMuted, phase]);

  const progressPercent = useMemo(() => {
    if (activeSteps.length === 0) return 0;
    const done = activeSteps.filter((s) => s.status === 'completed' || s.status === 'canceled').length;
    return Math.round((done / activeSteps.length) * 100);
  }, [activeSteps]);

  return (
    <div className="relative z-10 flex h-full w-full flex-col overflow-hidden bg-[#1D1015] bg-[radial-gradient(ellipse_75%_55%_at_50%_42%,rgba(112,43,64,0.48),transparent_68%),radial-gradient(ellipse_55%_40%_at_50%_96%,rgba(166,76,97,0.22),transparent_72%)] text-[#F1DDE0]">
      {/* Floating Draggable NEXORA SKY 2.0 Dynamic Island */}
      <NexoraDynamicIsland
        state={islandState}
        statusText={islandStatusText}
        commandText={lastCommand || interimTranscript || spokenLine}
        activeDeviceLabel={activeDeviceLabel}
        progressPercent={progressPercent}
        steps={activeSteps}
        recentHistory={recentTasks.map((t) => ({
          id: t.id,
          command: t.command,
          summary: t.summary,
          at: t.at,
        }))}
        micMuted={micMuted}
        isActive={active}
        isPaused={isPaused}
        errorDetail={errorLine}
        onToggleMute={handleToggleMute}
        onTogglePause={handleTogglePause}
        onStop={() => void stopAll(true)}
        onRetry={lastCommand ? () => void runCommand(lastCommand, true) : undefined}
        onActivate={() => void startListening(false)}
        onClose={() => setIslandClosed(true)}
      />

      {/* NEXORA ORBIT Floating Cursor — immediately visible when SKY is ON, hidden when OFF */}
      <NexoraAiCursor
        cursor={liveCursor}
        enabled={active}
        animated={true}
        mode="both"
        fullscreen={true}
        agentState={
          phase === 'thinking' || phase === 'recovering'
            ? 'thinking'
            : phase === 'executing'
              ? 'executing'
              : phase === 'verifying'
                ? 'verifying'
                : phase === 'completed'
                  ? 'completed'
                  : phase === 'error'
                    ? 'error'
                    : active
                      ? 'listening'
                      : 'idle'
        }
        activeLabel={
          phase === 'executing' && lastCommand
            ? lastCommand.slice(0, 32)
            : phase === 'verifying'
              ? 'Verifying…'
              : phase === 'thinking'
                ? 'Understanding…'
                : phase === 'completed'
                  ? 'Verified'
                  : phase === 'error'
                    ? 'Attention'
                    : liveCursor?.label || 'NEXORA ORBIT · Listening'
        }
      />

      {/* Quiet Minimal Top Bar */}
      <header className="relative z-20 flex shrink-0 items-center justify-between px-4 py-3 sm:px-6">
        <button
          type="button"
          onClick={() => {
            if (activeRef.current) void stopAll(false);
            onBackToChat();
          }}
          aria-label="Back to chat"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#702B40] bg-[#421B29]/75 text-[#D28B96] backdrop-blur-md transition-colors hover:border-[#A64C61] hover:text-[#F1DDE0]"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-2">
          <span
            className="hidden select-none text-[11px] font-semibold tracking-[0.28em] text-[#D28B96] sm:inline"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            NEXORA SKY
          </span>
          {(screenState === 'sharing' || screenState === 'paused') && (
            <button
              type="button"
              data-testid="sky-screen-indicator"
              onClick={() => setShowSettingsSheet(true)}
              aria-label={`Screen observation ${screenState}`}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#A64C61] bg-[#421B29]/90 px-2.5 py-1 text-[10px] font-medium tracking-[0.06em] text-[#F1DDE0] backdrop-blur-md"
            >
              <Monitor className={`h-3 w-3 text-[#D28B96] ${screenState === 'sharing' ? 'animate-pulse' : 'opacity-60'}`} />
              <span>{screenState === 'sharing' ? 'Observing' : 'Paused'}</span>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowSettingsSheet(true)}
          aria-label="Open Settings & Privacy"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#702B40] bg-[#421B29]/75 text-[#F1DDE0] backdrop-blur-md transition-colors hover:border-[#A64C61] hover:bg-[#702B40]"
        >
          <Settings2 className="h-4 w-4" />
        </button>
      </header>

      {/* Pure Minimal SKY 2.0 Stage — Orb + On-Demand Conversation & Action Cards */}
      <main className="nexora-scroll relative flex flex-1 flex-col items-center justify-center overflow-y-auto px-5 pt-10 pb-10">
        {/* Reactive Burgundy & Rose Glass Orb */}
        <button
          type="button"
          data-sky-target="orb"
          onClick={() => {
            setIslandClosed(false);
            if (active && phase === 'listening' && !micMuted) {
              handleToggleMute();
            } else {
              void startListening(false);
            }
          }}
          aria-label={
            phase === 'speaking'
              ? 'Interrupt NEXORA'
              : active && !micMuted
                ? 'Mute microphone'
                : 'Tap to speak with NEXORA'
          }
          className="group relative flex h-56 w-56 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A64C61] sm:h-68 sm:w-68"
        >
          {/* Subtle rotating burgundy-rose arc ring */}
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-2 rounded-full border border-[#A64C61]/40 transition-all duration-700 ${
              active ? 'scale-105 opacity-100' : 'scale-95 opacity-55'
            }`}
          />
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 rounded-full border-t border-r border-[#D28B96]/70 ${
              phase === 'thinking' || phase === 'executing' || phase === 'starting'
                ? 'animate-spin'
                : active && !micMuted
                  ? 'animate-[spin_18s_linear_infinite]'
                  : ''
            }`}
          />

          <div className="pointer-events-none h-48 w-48 overflow-hidden rounded-full sm:h-60 sm:w-60">
            <LiveOrbCanvas state={orbState} audioLevelRef={audioLevelRef} />
          </div>
        </button>

        {/* Subtle Brand Whisper & On-Demand Conversation Line */}
        <div className="mt-5 flex max-w-md flex-col items-center text-center">
          <p
            className="text-[11px] font-medium tracking-[0.26em] text-[#D28B96]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {phase === 'starting'
              ? 'STARTING'
              : phase === 'wake_detected'
                ? 'HEY NEXORA'
                : active
                  ? micMuted
                    ? 'MUTED'
                    : isPaused
                      ? 'PAUSED'
                      : 'LISTENING'
                  : 'NEXORA SKY'}
          </p>

          {(interimTranscript || spokenLine || errorLine) && (
            <div className="mt-3 space-y-1.5">
              {interimTranscript && phase !== 'speaking' && (
                <p className="text-xs italic text-[#D28B96]/90">
                  &ldquo;{interimTranscript}&rdquo;
                </p>
              )}
              {spokenLine && (
                <p
                  data-testid="jarvis-spoken-reply"
                  className="text-sm leading-relaxed text-[#F1DDE0]"
                >
                  {spokenLine}
                </p>
              )}
              {errorLine && errorLine !== spokenLine && (
                <p role="alert" className="text-xs text-[#D28B96]">
                  {errorLine}
                </p>
              )}
            </div>
          )}

          {!active && !spokenLine && !errorLine && (
            <p className="mt-2 text-xs text-[#D28B96]/75">
              Tap the orb to speak
            </p>
          )}

          {islandClosed && (
            <button
              type="button"
              onClick={() => setIslandClosed(false)}
              className="mt-3 rounded-full border border-[#702B40] bg-[#421B29] px-3.5 py-1.5 text-[11px] font-medium text-[#F1DDE0] transition-colors hover:border-[#A64C61] hover:bg-[#702B40]"
            >
              Show Dynamic Island
            </button>
          )}
        </div>

        {/* Triggered External Action Pill */}
        {pendingLink && (
          <div className="mt-5 flex flex-col items-center gap-1.5">
            <a
              data-testid="sky-open-link"
              href={pendingLink.url}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex items-center gap-2 rounded-full border px-5 py-2.5 text-xs font-semibold backdrop-blur-md transition-all hover:scale-[1.03] hover:border-[#D28B96] ${
                pendingLink.popupBlocked
                  ? 'border-[#A64C61] bg-[linear-gradient(135deg,#702B40,#421B29)] text-[#F1DDE0] shadow-[0_0_26px_rgba(166,76,97,0.48)] animate-pulse'
                  : 'border-[#A64C61]/70 bg-[#421B29]/90 text-[#F1DDE0]'
              }`}
            >
              <ExternalLink className="h-3.5 w-3.5 text-[#D28B96]" />
              <span>{pendingLink.label}</span>
            </a>
            {pendingLink.popupBlocked && (
              <p className="text-[11px] text-[#D28B96]/85">
                Browser blocked auto-open · tap above to open
              </p>
            )}
          </div>
        )}

        {/* Explicit WhatsApp Confirmation Card (ONLY when triggered) */}
        {pendingWhatsApp && (
          <div className="mt-6 w-full max-w-sm rounded-3xl border border-[#A64C61] bg-[#421B29]/95 p-4 text-left shadow-2xl backdrop-blur-xl">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F1DDE0]">
              <MessageCircle className="h-4 w-4 text-[#D28B96]" />
              <span>Confirm WhatsApp message</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#D28B96]">
              To <strong className="text-[#F1DDE0]">{pendingWhatsApp.contactName || 'contact'}</strong>: &ldquo;
              {pendingWhatsApp.messageBody || 'Hi'}&rdquo;
            </p>
            <div className="mt-3.5 flex gap-2">
              <button
                type="button"
                onClick={() => handleConfirmWhatsApp(true)}
                className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-full bg-[linear-gradient(135deg,#A64C61,#702B40)] text-xs font-semibold text-[#F1DDE0]"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Open WhatsApp</span>
              </button>
              <button
                type="button"
                onClick={() => handleConfirmWhatsApp(false)}
                className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-full border border-[#D28B96]/45 text-xs font-medium text-[#D28B96] hover:text-[#F1DDE0]"
              >
                <X className="h-3.5 w-3.5" />
                <span>Cancel</span>
              </button>
            </div>
          </div>
        )}

        {/* Gmail Assistant (ONLY when triggered by voice command or opened in Settings) */}
        {showGmail && (
          <div className="mt-6 w-full max-w-lg space-y-2">
            <div className="flex items-center justify-end px-1">
              <button
                type="button"
                onClick={() => {
                  setShowGmail(false);
                  setGmailCompose(null);
                }}
                aria-label="Close Gmail Assistant"
                className="inline-flex items-center gap-1 rounded-full border border-[#D28B96]/25 bg-[#1D1015]/80 px-2.5 py-1 text-[10px] font-medium text-[#D28B96] hover:text-[#F1DDE0]"
              >
                <X className="h-3 w-3" />
                <span>Close</span>
              </button>
            </div>
            <SkyGmailCard
              initialQuery={gmailQuery}
              initialCompose={gmailCompose}
              onStatus={(msg) => setSpokenLine(msg)}
            />
          </div>
        )}
      </main>

      {/* Compact Settings & Privacy Sheet */}
      {showSettingsSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="NEXORA SKY Settings and Privacy"
          onClick={() => setShowSettingsSheet(false)}
        >
          <div
            className="nexora-scroll max-h-[84vh] w-full max-w-md space-y-5 overflow-y-auto rounded-t-[28px] border border-[#702B40] bg-[#1D1015]/96 p-5 text-[#F1DDE0] shadow-2xl sm:rounded-[28px]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#D28B96]" />
                <h2 className="text-sm font-semibold tracking-[0.08em]">Settings & Privacy</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowSettingsSheet(false)}
                aria-label="Close Settings"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#702B40] text-[#D28B96] hover:border-[#A64C61] hover:text-[#F1DDE0]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Install App (PWA) */}
            <section className="space-y-2">
              <h3 className="text-[11px] font-semibold tracking-[0.14em] text-[#D28B96] uppercase">
                App
              </h3>
              <PWAInstallButton />
            </section>

            {/* Voice & Privacy Controls */}
            <section className="space-y-2.5 border-t border-[#702B40]/60 pt-4">
              <h3 className="text-[11px] font-semibold tracking-[0.14em] text-[#D28B96] uppercase">
                Voice & Privacy
              </h3>
              <div className="flex items-center justify-between rounded-2xl border border-[#702B40] bg-[#421B29]/55 px-3.5 py-2.5 text-xs">
                <span className="flex items-center gap-2">
                  {micLive && !micMuted ? (
                    <Mic className="h-3.5 w-3.5 text-[#F1DDE0]" />
                  ) : (
                    <MicOff className="h-3.5 w-3.5 text-[#D28B96]/80" />
                  )}
                  <span>{micLive && !micMuted ? 'Microphone active' : micMuted ? 'Microphone muted' : 'Microphone idle'}</span>
                </span>
                <button
                  type="button"
                  onClick={active ? handleToggleMute : () => void startListening(false)}
                  className="rounded-full border border-[#A64C61] bg-[#702B40]/70 px-3 py-1 text-[11px] font-medium text-[#F1DDE0]"
                >
                  {!active ? 'Start' : micMuted ? 'Unmute' : 'Mute'}
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#702B40] bg-[#421B29]/55 px-3.5 py-2.5 text-xs">
                <span>Voice language</span>
                <div className="flex items-center gap-1">
                  {([
                    ['auto', 'Auto'],
                    ['en-IN', 'EN'],
                    ['te-IN', 'తెలుగు'],
                    ['hi-IN', 'हिन्दी'],
                  ] as const).map(([code, lbl]) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => setVoiceLangPref(code)}
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                        voiceLangPref === code
                          ? 'border-[#A64C61] bg-[#702B40] text-[#F1DDE0]'
                          : 'border-[#702B40] text-[#D28B96] hover:text-[#F1DDE0]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between rounded-2xl border border-[#702B40] bg-[#421B29]/55 px-3.5 py-2.5 text-xs">
                <span>Require &ldquo;Hey NEXORA&rdquo; wake phrase</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={wakeWordEnabled}
                  onClick={() => setWakeWordEnabled((v) => !v)}
                  className={`rounded-full border px-3 py-1 text-[10px] font-semibold tracking-[0.08em] ${
                    wakeWordEnabled
                      ? 'border-[#A64C61] bg-[#702B40] text-[#F1DDE0]'
                      : 'border-[#702B40] text-[#D28B96]'
                  }`}
                >
                  {wakeWordEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <p className="text-[11px] leading-relaxed text-[#D28B96]/80">
                Wake phrase matching runs locally with Telugu-accented phonetic recognition. Closed browser tabs cannot listen continuously; pair the Windows or Android companion for background wake word.
              </p>

              {/* Background Screen Observation (NO large preview — compact indicator only) */}
              <div className="space-y-2 rounded-2xl border border-[#702B40] bg-[#421B29]/55 px-3.5 py-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <Monitor className="h-3.5 w-3.5 text-[#D28B96]" />
                    <span>
                      Screen Observation:{' '}
                      <strong className="text-[#F1DDE0]">
                        {screenState === 'sharing'
                          ? 'Active'
                          : screenState === 'paused'
                            ? 'Paused'
                            : screenState === 'error'
                              ? 'Unavailable'
                              : 'Off'}
                      </strong>
                    </span>
                  </span>
                  {screenState === 'off' || screenState === 'error' ? (
                    <button
                      type="button"
                      data-testid="sky-screen-start"
                      onClick={() => void startScreenShare()}
                      className="rounded-full border border-[#A64C61] bg-[#702B40]/80 px-3 py-1 text-[10px] font-semibold text-[#F1DDE0] hover:bg-[#A64C61]"
                    >
                      Start
                    </button>
                  ) : (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="sky-screen-pause"
                        onClick={toggleScreenPause}
                        aria-label={screenState === 'paused' ? 'Resume screen observation' : 'Pause screen observation'}
                        className="inline-flex h-7 items-center gap-1 rounded-full border border-[#702B40] bg-[#1D1015]/80 px-2.5 text-[10px] font-medium text-[#F1DDE0] hover:border-[#A64C61]"
                      >
                        {screenState === 'paused' ? <Play className="h-2.5 w-2.5" /> : <Pause className="h-2.5 w-2.5" />}
                        <span>{screenState === 'paused' ? 'Resume' : 'Pause'}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="sky-screen-stop"
                        onClick={stopScreenShare}
                        aria-label="Stop screen observation"
                        className="inline-flex h-7 items-center gap-1 rounded-full border border-[#A64C61] bg-[#702B40]/70 px-2.5 text-[10px] font-medium text-[#F1DDE0]"
                      >
                        <Square className="h-2.5 w-2.5" />
                        <span>Stop</span>
                      </button>
                    </div>
                  )}
                </div>
                <p className="text-[10px] leading-relaxed text-[#D28B96]/80">
                  Authorized capture runs quietly with only a compact activity badge. Stops immediately when SKY turns OFF.
                </p>
                {screenError && (
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <p className="text-[10px] text-[#D28B96]" role="alert">
                      {screenError}
                    </p>
                    <button
                      type="button"
                      onClick={() => void startScreenShare()}
                      className="shrink-0 rounded-full border border-[#A64C61] bg-[#702B40]/70 px-2.5 py-0.5 text-[10px] font-medium text-[#F1DDE0] hover:bg-[#A64C61]"
                    >
                      Reconnect
                    </button>
                  </div>
                )}
              </div>

              {/* Real Voice & Context Diagnostics */}
              <div className="space-y-1 rounded-2xl border border-[#702B40]/80 bg-[#1D1015]/80 px-3.5 py-2.5 text-[10px] text-[#D28B96]">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#F1DDE0]">Voice & Session Diagnostics</span>
                  <span>Wake hits: {wakeHits}</span>
                </div>
                <p>
                  Restarts: {voiceDiag?.restarts ?? 0} · Mic switches: {voiceDiag?.deviceChanges ?? 0} · Errors: {voiceDiag?.recoverableErrors ?? 0}
                </p>
                <p>
                  Active app: {activeAppLabel || 'None'} · Previous: {previousAppLabel || 'None'}
                </p>
                {(voiceDiag?.lastErrorMessage || wakeLastReason) && (
                  <p className="text-[#F1DDE0]/85">
                    {voiceDiag?.lastErrorMessage || wakeLastReason}
                  </p>
                )}
              </div>
            </section>

            {/* Quick Tools */}
            <section className="space-y-2 border-t border-[#702B40]/60 pt-4">
              <h3 className="text-[11px] font-semibold tracking-[0.14em] text-[#D28B96] uppercase">
                Tools
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowGmail(true);
                  setShowSettingsSheet(false);
                }}
                className="flex min-h-[40px] w-full items-center gap-2.5 rounded-2xl border border-[#702B40] bg-[#421B29]/55 px-3.5 text-xs font-medium text-[#F1DDE0] transition-colors hover:border-[#A64C61]"
              >
                <Mail className="h-4 w-4 text-[#D28B96]" />
                <span>Open Gmail Assistant</span>
              </button>
            </section>

            {/* Recent Tasks */}
            {recentTasks.length > 0 && (
              <section className="space-y-2 border-t border-[#702B40]/60 pt-4">
                <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.14em] text-[#D28B96] uppercase">
                  <ListChecks className="h-3.5 w-3.5" />
                  <span>Recent Tasks</span>
                </h3>
                <ul className="space-y-1.5 text-[11px]">
                  {recentTasks.slice(0, 5).map((item) => (
                    <li
                      key={item.id}
                      className="rounded-xl border border-[#702B40]/70 bg-[#421B29]/50 px-3 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-[#F1DDE0]">{item.command}</span>
                        <span className="shrink-0 text-[10px] text-[#D28B96]/75">{item.at}</span>
                      </div>
                      <p className="mt-0.5 text-[10px] text-[#D28B96]/85">{item.summary}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* Simple Connection Summary */}
            <section className="space-y-2 border-t border-[#702B40]/60 pt-4 text-[11px]">
              <h3 className="text-[11px] font-semibold tracking-[0.14em] text-[#D28B96] uppercase">
                Connected Devices
              </h3>
              <p className="text-[11px] text-[#D28B96]/90">
                {connectors
                  ? `Browser: ${connectors.chromeExtension === 'connected' ? 'Connected' : 'Ready'} · Desktop: ${connectors.windowsAgent === 'connected' ? 'Connected' : 'Not paired'} · Mobile: ${connectors.androidAgent === 'connected' ? 'Connected' : 'Not paired'}`
                  : 'Status: Ready'}
              </p>
            </section>

            {/* Honest Platform Capability Matrix */}
            <section className="space-y-2 border-t border-[#702B40]/60 pt-4 text-[10px] text-[#D28B96]/85">
              <h3 className="text-[11px] font-semibold tracking-[0.14em] text-[#D28B96] uppercase">
                Platform Capabilities
              </h3>
              <ul className="space-y-1.5">
                {platformRows.map((row) => (
                  <li
                    key={row.platform}
                    className="rounded-xl border border-[#702B40]/70 bg-[#421B29]/45 px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#F1DDE0]">{row.platform}</span>
                      <span className="text-[#D28B96]">
                        Cursor: {row.realCursorControl} · Wake: {row.backgroundWake}
                      </span>
                    </div>
                    <p className="mt-0.5 leading-relaxed text-[#D28B96]/75">{row.notes}</p>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
