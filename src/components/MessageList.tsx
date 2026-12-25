import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Check,
  Copy,
  Download,
  FileText,
  Flag,
  Loader2,
  Maximize2,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Share2,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import type { ChatMessage, GeneratedImagePayload } from '../types';
import {
  buildResponseReport,
  detectSpeechLang,
  loadResponseReactions,
  REPORT_REASONS,
  saveResponseReactions,
  saveResponseReport,
  stripMarkdownForSpeech,
  toggleResponseReaction,
  type ReportReasonId,
} from '../utils/responseActions';
import { NexoraBrandMark } from './NexoraBrandMark';

interface MessageListProps {
  messages: ChatMessage[];
  onRetry?: (messageId: string) => void;
  onRegenerateText?: (messageId: string) => void;
  onRegenerateImage?: (message: ChatMessage) => void;
  onEditImage?: (image: GeneratedImagePayload) => void;
  onNotify?: (msg: string) => void;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const parts = dataUrl.split(',');
  const header = parts[0] || '';
  const base64 = parts[1] || '';
  const mimeMatch = header.match(/data:([^;]+)/);
  const mime = mimeMatch?.[1] || 'image/png';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function MessageList({
  messages,
  onRetry,
  onRegenerateText,
  onRegenerateImage,
  onEditImage,
  onNotify,
}: MessageListProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const speechModeRef = useRef<'audio' | 'browser' | null>(null);
  const openMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [reactions, setReactions] = useState<Record<string, 'like' | 'dislike'>>(() =>
    loadResponseReactions(),
  );
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [speechPaused, setSpeechPaused] = useState(false);
  const [loadingTtsId, setLoadingTtsId] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [menuDirection, setMenuDirection] = useState<'up' | 'down'>('up');
  const [reportTarget, setReportTarget] = useState<{ id: string; content: string } | null>(null);
  const [reportReason, setReportReason] = useState<ReportReasonId>('inaccurate');
  const [reportNote, setReportNote] = useState('');
  const [previewImage, setPreviewImage] = useState<GeneratedImagePayload | null>(null);

  const stopSpeech = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synthesis cancel errors
      }
    }
    speechModeRef.current = null;
    setSpeakingId(null);
    setSpeechPaused(false);
    setLoadingTtsId(null);
  };

  useEffect(() => {
    return () => {
      stopSpeech();
    };
  }, []);

  useEffect(() => {
    if (!openMenuId) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        openMenuContainerRef.current &&
        !openMenuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuId(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuId]);

  const startBrowserSpeechFallback = (id: string, rawText: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      onNotify?.('Voice playback unavailable on this device.');
      stopSpeech();
      return;
    }
    const cleaned = stripMarkdownForSpeech(rawText);
    if (!cleaned) {
      stopSpeech();
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cleaned);
      utterance.lang = detectSpeechLang(cleaned);
      utterance.onend = () => stopSpeech();
      utterance.onerror = () => stopSpeech();
      speechModeRef.current = 'browser';
      setLoadingTtsId(null);
      setSpeechPaused(false);
      setSpeakingId(id);
      window.speechSynthesis.speak(utterance);
    } catch {
      onNotify?.('Could not start voice playback.');
      stopSpeech();
    }
  };

  const handleToggleSpeak = async (id: string, text: string) => {
    // If loading this message, cancel
    if (loadingTtsId === id) {
      stopSpeech();
      return;
    }

    // If this message is already active, toggle pause / resume
    if (speakingId === id) {
      if (speechModeRef.current === 'audio' && audioRef.current) {
        if (audioRef.current.paused) {
          try {
            await audioRef.current.play();
            setSpeechPaused(false);
          } catch {
            stopSpeech();
          }
        } else {
          audioRef.current.pause();
          setSpeechPaused(true);
        }
        return;
      }
      if (
        speechModeRef.current === 'browser' &&
        typeof window !== 'undefined' &&
        'speechSynthesis' in window
      ) {
        if (speechPaused || window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
          setSpeechPaused(false);
        } else {
          window.speechSynthesis.pause();
          setSpeechPaused(true);
        }
        return;
      }
    }

    stopSpeech();
    setLoadingTtsId(id);
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        startBrowserSpeechFallback(id, text);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audioRef.current = audio;
      audioUrlRef.current = url;
      speechModeRef.current = 'audio';
      setLoadingTtsId(null);
      setSpeechPaused(false);
      setSpeakingId(id);
      audio.onended = () => stopSpeech();
      audio.onerror = () => {
        startBrowserSpeechFallback(id, text);
      };
      await audio.play();
    } catch {
      startBrowserSpeechFallback(id, text);
    }
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [
    messages.length,
    messages[messages.length - 1]?.content,
    messages[messages.length - 1]?.generatedImage?.id,
  ]);

  useEffect(() => {
    if (!previewImage && !reportTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewImage(null);
        setReportTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewImage, reportTarget]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onNotify?.('Copied');
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Fallback via temporary textarea for older Android WebViews
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        setCopiedId(id);
        onNotify?.('Copied');
        setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
      } catch {
        onNotify?.('Could not copy response.');
      }
    }
  };

  const handleReaction = (id: string, clicked: 'like' | 'dislike') => {
    setReactions((prev) => {
      const nextValue = toggleResponseReaction(prev[id] ?? null, clicked);
      const next = { ...prev };
      if (nextValue) {
        next[id] = nextValue;
      } else {
        delete next[id];
      }
      saveResponseReactions(next);
      return next;
    });
  };

  const handleShareText = async (id: string, text: string) => {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: 'NEXORA AI',
          text,
        });
        return;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
    await handleCopy(id, text);
    onNotify?.('Response copied to share.');
  };

  const handleToggleMoreMenu = (id: string, buttonEl: HTMLButtonElement) => {
    if (openMenuId === id) {
      setOpenMenuId(null);
      return;
    }
    const rect = buttonEl.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    setMenuDirection(spaceBelow < 245 ? 'up' : 'down');
    setOpenMenuId(id);
  };

  const handleSubmitReport = () => {
    if (!reportTarget) return;
    const record = buildResponseReport({
      messageId: reportTarget.id,
      content: reportTarget.content,
      reason: reportReason,
      note: reportNote,
    });
    saveResponseReport(record);
    setReportTarget(null);
    setReportReason('inaccurate');
    setReportNote('');
    onNotify?.('Report submitted. Thank you for helping improve NEXORA AI.');
  };

  const handleDownload = (img: GeneratedImagePayload) => {
    try {
      const ext = img.mimeType.includes('jpeg') ? 'jpg' : img.mimeType.includes('webp') ? 'webp' : 'png';
      const link = document.createElement('a');
      link.href = img.dataUrl;
      link.download = `nexora-ai-${img.id}.${ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      onNotify?.('Image saved.');
    } catch {
      onNotify?.('Could not download image.');
    }
  };

  const handleShare = async (img: GeneratedImagePayload) => {
    try {
      const blob = dataUrlToBlob(img.dataUrl);
      const ext = img.mimeType.includes('jpeg') ? 'jpg' : 'png';
      const file = new File([blob], `nexora-ai-${img.id}.${ext}`, { type: img.mimeType });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: 'NEXORA AI Image',
          text: img.prompt,
          files: [file],
        });
        return;
      }
      if (navigator.clipboard && 'write' in navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
        onNotify?.('Image copied to clipboard.');
        return;
      }
      handleDownload(img);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      onNotify?.('Sharing is unavailable on this browser. Image downloaded instead.');
      handleDownload(img);
    }
  };

  return (
    <>
      <div className="nexora-scroll flex-1 overflow-y-auto px-4 sm:px-6 pt-20 pb-6">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-7">
          {messages.map((msg) => {
            const isUser = msg.role === 'user';

            if (isUser) {
              return (
                <div key={msg.id} className="flex flex-col items-end gap-2">
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="flex flex-wrap justify-end gap-2 max-w-[85%]">
                      {msg.attachments.map((att) =>
                        att.previewUrl ? (
                          <img
                            key={att.id}
                            src={att.previewUrl}
                            alt={att.name}
                            className="h-32 w-auto max-w-[220px] rounded-2xl object-cover border border-[#D28B96]/35 shadow-[0_8px_22px_rgba(29,16,21,0.52)]"
                          />
                        ) : (
                          <div
                            key={att.id}
                            className="nexora-glass-pill flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs text-[#F1DDE0]"
                          >
                            <FileText className="h-3.5 w-3.5 text-[#D28B96]" />
                            <span className="truncate max-w-[160px]">{att.name}</span>
                          </div>
                        ),
                      )}
                    </div>
                  )}
                  {msg.content.trim() && (
                    <div className="nexora-user-bubble max-w-[86%] sm:max-w-[78%] rounded-[22px] rounded-br-md px-4.5 py-3 text-[15px] leading-relaxed text-[#F1DDE0] whitespace-pre-wrap break-words">
                      {msg.content}
                    </div>
                  )}
                </div>
              );
            }

            return (
              <div key={msg.id} className="group flex items-start gap-3.5">
                <div className="mt-1 shrink-0 opacity-95">
                  <NexoraBrandMark size={26} />
                </div>
                <div className="min-w-0 flex-1 space-y-2.5">
                  {msg.error ? (
                    <div className="nexora-glass-card rounded-2xl border-[#A64C61]/55 px-4 py-3 text-sm text-[#F1DDE0]">
                      <p>{msg.error}</p>
                      {onRetry && (
                        <button
                          type="button"
                          onClick={() => onRetry(msg.id)}
                          className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#D28B96] hover:text-[#F1DDE0] transition-colors"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Try again</span>
                        </button>
                      )}
                    </div>
                  ) : msg.isGeneratingImage ? (
                    <div className="nexora-glass-card max-w-sm overflow-hidden rounded-3xl p-2">
                      <div className="nexora-shimmer flex aspect-square w-full flex-col items-center justify-center gap-3 rounded-2xl px-6 text-center">
                        <Sparkles className="h-7 w-7 text-[#D28B96] animate-pulse" />
                        <p className="text-sm font-medium text-[#F1DDE0]">Creating your image…</p>
                        {msg.imagePrompt && (
                          <p className="line-clamp-2 text-xs text-[#D28B96]">{msg.imagePrompt}</p>
                        )}
                      </div>
                    </div>
                  ) : msg.generatedImage ? (
                    <div className="nexora-glass-card max-w-md overflow-hidden rounded-3xl p-2">
                      <div className="relative overflow-hidden rounded-2xl bg-[#1D1015]/60">
                        <img
                          src={msg.generatedImage.dataUrl}
                          alt={msg.generatedImage.prompt}
                          onClick={() => setPreviewImage(msg.generatedImage || null)}
                          className="w-full h-auto max-h-[520px] object-contain cursor-zoom-in block"
                        />
                        <button
                          type="button"
                          onClick={() => setPreviewImage(msg.generatedImage || null)}
                          aria-label="Open full image preview"
                          className="nexora-glass-pill absolute top-2.5 right-2.5 inline-flex h-8 w-8 items-center justify-center rounded-full text-[#F1DDE0] hover:border-[#D28B96]/65 transition-colors"
                        >
                          <Maximize2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 px-1.5 pb-1">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-[#F1DDE0]">
                            {msg.generatedImage.prompt}
                          </p>
                          <p className="text-[11px] capitalize text-[#D28B96]">
                            {msg.generatedImage.mode === 'edit' ? 'Edited' : msg.generatedImage.style} ·{' '}
                            {msg.generatedImage.aspectRatio}
                          </p>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleDownload(msg.generatedImage!)}
                            aria-label="Download image"
                            className="nexora-glass-pill inline-flex h-8 w-8 items-center justify-center rounded-full text-[#F1DDE0] hover:border-[#D28B96]/65 transition-colors"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleShare(msg.generatedImage!)}
                            aria-label="Share image"
                            className="nexora-glass-pill inline-flex h-8 w-8 items-center justify-center rounded-full text-[#F1DDE0] hover:border-[#D28B96]/65 transition-colors"
                          >
                            <Share2 className="h-3.5 w-3.5" />
                          </button>
                          {onEditImage && (
                            <button
                              type="button"
                              onClick={() => onEditImage(msg.generatedImage!)}
                              aria-label="Edit this image"
                              className="nexora-glass-pill inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[#D28B96] hover:text-[#F1DDE0] hover:border-[#D28B96]/65 transition-colors"
                            >
                              <Wand2 className="h-3 w-3" />
                              <span>Edit</span>
                            </button>
                          )}
                          {onRegenerateImage && (
                            <button
                              type="button"
                              onClick={() => onRegenerateImage(msg)}
                              aria-label="Regenerate image"
                              className="nexora-glass-pill inline-flex h-8 w-8 items-center justify-center rounded-full text-[#F1DDE0] hover:border-[#D28B96]/65 transition-colors"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="nexora-glass-card rounded-3xl rounded-tl-md px-4.5 py-3.5">
                      <div className="nexora-prose">
                        {msg.content ? (
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                        ) : msg.isStreaming ? (
                          <div className="flex items-center gap-1.5 py-1.5" aria-label="NEXORA AI is responding">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#D28B96] animate-pulse" />
                            <span className="h-1.5 w-1.5 rounded-full bg-[#A64C61] animate-pulse [animation-delay:160ms]" />
                            <span className="h-1.5 w-1.5 rounded-full bg-[#702B40] animate-pulse [animation-delay:320ms]" />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {!msg.isStreaming && !msg.isGeneratingImage && !msg.generatedImage && msg.content && !msg.error && (() => {
                    const reaction = reactions[msg.id] ?? null;
                    const isSpeakingThis = speakingId === msg.id;
                    const isLoadingThis = loadingTtsId === msg.id;
                    const isCopiedThis = copiedId === msg.id;
                    const isMenuOpen = openMenuId === msg.id;

                    return (
                      <div
                        role="toolbar"
                        aria-label="Response actions"
                        className="flex flex-wrap items-center gap-1.5 pt-0.5 pl-0.5 max-w-full"
                      >
                        {/* 1. Copy */}
                        <button
                          type="button"
                          onClick={() => void handleCopy(msg.id, msg.content)}
                          aria-label={isCopiedThis ? 'Copied' : 'Copy response'}
                          title={isCopiedThis ? 'Copied' : 'Copy'}
                          className={`nexora-action-btn ${
                            isCopiedThis ? 'nexora-action-btn-active px-2.5 gap-1.5' : 'w-8'
                          }`}
                        >
                          {isCopiedThis ? (
                            <>
                              <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
                              <span className="text-[11px] font-medium whitespace-nowrap">Copied</span>
                            </>
                          ) : (
                            <Copy className="h-[15px] w-[15px]" strokeWidth={1.85} />
                          )}
                        </button>

                        {/* 2. Like */}
                        <button
                          type="button"
                          onClick={() => handleReaction(msg.id, 'like')}
                          aria-label="Like response"
                          aria-pressed={reaction === 'like'}
                          title="Like"
                          className={`nexora-action-btn w-8 ${
                            reaction === 'like' ? 'nexora-action-btn-active' : ''
                          }`}
                        >
                          <ThumbsUp
                            className={`h-[15px] w-[15px] transition-transform ${
                              reaction === 'like' ? 'fill-[#D28B96] text-[#F1DDE0] scale-105' : ''
                            }`}
                            strokeWidth={1.85}
                          />
                        </button>

                        {/* 3. Dislike */}
                        <button
                          type="button"
                          onClick={() => handleReaction(msg.id, 'dislike')}
                          aria-label="Dislike response"
                          aria-pressed={reaction === 'dislike'}
                          title="Dislike"
                          className={`nexora-action-btn w-8 ${
                            reaction === 'dislike' ? 'nexora-action-btn-active' : ''
                          }`}
                        >
                          <ThumbsDown
                            className={`h-[15px] w-[15px] transition-transform ${
                              reaction === 'dislike' ? 'fill-[#D28B96] text-[#F1DDE0] scale-105' : ''
                            }`}
                            strokeWidth={1.85}
                          />
                        </button>

                        {/* 4. Read Aloud / Pause / Resume / Stop */}
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleToggleSpeak(msg.id, msg.content)}
                            aria-label={
                              isLoadingThis
                                ? 'Loading voice playback'
                                : isSpeakingThis
                                  ? speechPaused
                                    ? 'Resume reading aloud'
                                    : 'Pause reading aloud'
                                  : 'Read aloud'
                            }
                            aria-pressed={isSpeakingThis}
                            title={
                              isLoadingThis
                                ? 'Loading…'
                                : isSpeakingThis
                                  ? speechPaused
                                    ? 'Resume'
                                    : 'Pause'
                                  : 'Read aloud'
                            }
                            className={`nexora-action-btn ${
                              isSpeakingThis || isLoadingThis
                                ? 'nexora-action-btn-active w-8'
                                : 'w-8'
                            }`}
                          >
                            {isLoadingThis ? (
                              <Loader2 className="h-[15px] w-[15px] animate-spin" strokeWidth={2} />
                            ) : isSpeakingThis ? (
                              speechPaused ? (
                                <Play className="h-[14px] w-[14px] fill-[#F1DDE0]" strokeWidth={1.85} />
                              ) : (
                                <Pause className="h-[14px] w-[14px] fill-[#F1DDE0]" strokeWidth={1.85} />
                              )
                            ) : (
                              <Volume2 className="h-[15px] w-[15px]" strokeWidth={1.85} />
                            )}
                          </button>

                          {isSpeakingThis && (
                            <button
                              type="button"
                              onClick={stopSpeech}
                              aria-label="Stop reading aloud"
                              title="Stop"
                              className="nexora-action-btn w-8"
                            >
                              <Square className="h-3 w-3 fill-[#D28B96] text-[#D28B96]" strokeWidth={1.8} />
                            </button>
                          )}
                        </div>

                        {/* 5. Share */}
                        <button
                          type="button"
                          onClick={() => void handleShareText(msg.id, msg.content)}
                          aria-label="Share response"
                          title="Share"
                          className="nexora-action-btn w-8"
                        >
                          <Share2 className="h-[15px] w-[15px]" strokeWidth={1.85} />
                        </button>

                        {/* 6. Three-Dot More Menu */}
                        <div
                          ref={isMenuOpen ? openMenuContainerRef : undefined}
                          className="relative inline-flex"
                        >
                          <button
                            type="button"
                            onClick={(e) => handleToggleMoreMenu(msg.id, e.currentTarget)}
                            aria-label="More response actions"
                            aria-haspopup="menu"
                            aria-expanded={isMenuOpen}
                            title="More"
                            className={`nexora-action-btn w-8 ${
                              isMenuOpen ? 'nexora-action-btn-active' : ''
                            }`}
                          >
                            <MoreHorizontal className="h-4 w-4" strokeWidth={2} />
                          </button>

                          {isMenuOpen && (
                            <div
                              role="menu"
                              aria-label="More response options"
                              className={`nexora-action-menu fixed sm:absolute right-4 sm:right-auto sm:left-0 z-40 w-52 rounded-2xl p-1.5 ${
                                menuDirection === 'up'
                                  ? 'bottom-24 sm:bottom-10'
                                  : 'nexora-action-menu-top top-24 sm:top-10'
                              }`}
                            >
                              {onRegenerateText && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    onRegenerateText(msg.id);
                                  }}
                                  className="flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium text-[#F1DDE0] hover:bg-[#421B29] active:bg-[#702B40]/65 transition-colors"
                                >
                                  <RefreshCw className="h-4 w-4 shrink-0 text-[#D28B96]" strokeWidth={1.85} />
                                  <span>Regenerate Response</span>
                                </button>
                              )}

                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  void handleCopy(msg.id, msg.content);
                                }}
                                className="flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium text-[#F1DDE0] hover:bg-[#421B29] active:bg-[#702B40]/65 transition-colors"
                              >
                                <Copy className="h-4 w-4 shrink-0 text-[#D28B96]" strokeWidth={1.85} />
                                <span>Copy Response</span>
                              </button>

                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  void handleToggleSpeak(msg.id, msg.content);
                                }}
                                className="flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium text-[#F1DDE0] hover:bg-[#421B29] active:bg-[#702B40]/65 transition-colors"
                              >
                                <Volume2 className="h-4 w-4 shrink-0 text-[#D28B96]" strokeWidth={1.85} />
                                <span>
                                  {isSpeakingThis
                                    ? speechPaused
                                      ? 'Resume Aloud'
                                      : 'Pause Aloud'
                                    : 'Read Aloud'}
                                </span>
                              </button>

                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  void handleShareText(msg.id, msg.content);
                                }}
                                className="flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium text-[#F1DDE0] hover:bg-[#421B29] active:bg-[#702B40]/65 transition-colors"
                              >
                                <Share2 className="h-4 w-4 shrink-0 text-[#D28B96]" strokeWidth={1.85} />
                                <span>Share</span>
                              </button>

                              <div className="my-1 border-t border-[#702B40]/75" />

                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  setReportTarget({ id: msg.id, content: msg.content });
                                  setReportReason('inaccurate');
                                  setReportNote('');
                                }}
                                className="flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium text-[#D28B96] hover:bg-[#421B29] hover:text-[#F1DDE0] active:bg-[#A64C61]/55 transition-colors"
                              >
                                <Flag className="h-4 w-4 shrink-0 text-[#D28B96]" strokeWidth={1.85} />
                                <span>Report Response</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} className="h-2" />
        </div>
      </div>

      {/* Fullscreen Burgundy Glass Image Preview Lightbox */}
      {previewImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
          onClick={() => setPreviewImage(null)}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#1D1015]/86 backdrop-blur-md p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="nexora-glass-strong relative flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl p-3"
          >
            <div className="flex items-center justify-between gap-3 px-2 pb-2.5">
              <p className="truncate text-sm font-medium text-[#F1DDE0]">{previewImage.prompt}</p>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                aria-label="Close preview"
                className="nexora-glass-pill inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#F1DDE0] hover:border-[#D28B96]/65"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={previewImage.dataUrl}
              alt={previewImage.prompt}
              className="max-h-[68dvh] w-full rounded-2xl object-contain bg-[#1D1015]/70"
            />
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2 px-1">
              <button
                type="button"
                onClick={() => handleDownload(previewImage)}
                className="nexora-glass-pill inline-flex h-10 items-center gap-2 rounded-full px-4 text-xs font-semibold text-[#F1DDE0]"
              >
                <Download className="h-3.5 w-3.5 text-[#D28B96]" />
                <span>Download</span>
              </button>
              <button
                type="button"
                onClick={() => void handleShare(previewImage)}
                className="nexora-glass-pill inline-flex h-10 items-center gap-2 rounded-full px-4 text-xs font-semibold text-[#F1DDE0]"
              >
                <Share2 className="h-3.5 w-3.5 text-[#D28B96]" />
                <span>Share</span>
              </button>
              {onEditImage && (
                <button
                  type="button"
                  onClick={() => {
                    onEditImage(previewImage);
                    setPreviewImage(null);
                  }}
                  className="nexora-accent-button inline-flex h-10 items-center gap-2 rounded-full px-4 text-xs font-semibold"
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  <span>Edit image</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* In-Place Burgundy Glass Report Response Dialog */}
      {reportTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Report response"
          onClick={() => setReportTarget(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1D1015]/82 backdrop-blur-md p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="nexora-glass-strong w-full max-w-md rounded-3xl p-5 space-y-4 border border-[#D28B96]/30"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Flag className="h-4.5 w-4.5 text-[#D28B96]" strokeWidth={1.9} />
                <h2
                  className="text-base font-semibold text-[#F1DDE0]"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  Report Response
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                aria-label="Close report dialog"
                className="nexora-action-btn w-8 rounded-full"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-1.5" role="radiogroup" aria-label="Reason for report">
              {REPORT_REASONS.map((opt) => {
                const selected = reportReason === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setReportReason(opt.id)}
                    className={`flex min-h-[40px] w-full items-center justify-between rounded-xl border px-3.5 text-left text-sm transition-colors ${
                      selected
                        ? 'border-[#A64C61] bg-[#A64C61]/28 text-[#F1DDE0]'
                        : 'border-[#702B40]/75 bg-[#1D1015]/45 text-[#D28B96] hover:bg-[#421B29]/75 hover:text-[#F1DDE0]'
                    }`}
                  >
                    <span>{opt.label}</span>
                    {selected && <Check className="h-4 w-4 text-[#F1DDE0] shrink-0" />}
                  </button>
                );
              })}
            </div>

            <div>
              <label htmlFor="nexora-report-note" className="block text-xs font-medium text-[#D28B96] mb-1.5">
                Additional details (optional)
              </label>
              <textarea
                id="nexora-report-note"
                rows={2}
                maxLength={400}
                value={reportNote}
                onChange={(e) => setReportNote(e.target.value)}
                placeholder="Tell us what went wrong…"
                className="nexora-input w-full resize-none rounded-xl px-3 py-2 text-sm"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                className="nexora-glass-pill inline-flex h-10 items-center justify-center rounded-full px-4 text-xs font-semibold text-[#D28B96] hover:text-[#F1DDE0]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitReport}
                className="nexora-accent-button inline-flex h-10 items-center justify-center rounded-full px-4 text-xs font-semibold"
              >
                Submit Report
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
