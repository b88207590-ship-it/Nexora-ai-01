import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowDown,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  Eye,
  GitBranch,
  ImageOff,
  ListOrdered,
  Pencil,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import {
  classifyImageSource,
  isSafeImageSrc,
  normalizeLanguageLabel,
  parseDetailsBlock,
  parseDiagramBlock,
  parseImageCaptionAndNotice,
  parsePromptCardContent,
  parseStepsBlock,
  tokenizeCodeLine,
} from '../utils/richMessageParser';

interface RichMessageRendererProps {
  content: string;
  onCopy?: (text: string) => void;
  onRegenerate?: () => void;
  onPreviewImage?: (src: string, alt: string) => void;
}

function PromptCard({
  raw,
  onCopy,
  onRegenerate,
}: {
  raw: string;
  onCopy?: (text: string) => void;
  onRegenerate?: () => void;
}) {
  const parsed = parsePromptCardContent(raw);
  const [editing, setEditing] = useState(false);
  const [promptText, setPromptText] = useState(parsed.prompt);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(promptText);
      setCopied(true);
      onCopy?.(promptText);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      onCopy?.(promptText);
    }
  };

  return (
    <div
      data-testid="nexora-prompt-card"
      className="my-3 overflow-hidden rounded-2xl border border-[#D28B96]/35 bg-[#1D1015]/80 shadow-[0_10px_28px_rgba(29,16,21,0.5)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D28B96]/20 bg-[#421B29]/75 px-3.5 py-2.5">
        <div className="min-w-0 flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#D28B96]" />
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold tracking-wide text-[#F1DDE0]">
              {parsed.title}
            </p>
            {parsed.description && (
              <p className="truncate text-[10px] text-[#D28B96]/85">{parsed.description}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex h-7 items-center gap-1 rounded-full border border-[#D28B96]/30 bg-[#702B40]/65 px-2.5 text-[11px] font-medium text-[#F1DDE0] hover:bg-[#A64C61]/70 transition-colors"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy prompt'}</span>
          </button>
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-full border border-[#D28B96]/25 bg-[#1D1015]/55 px-2.5 text-[11px] font-medium text-[#D28B96] hover:text-[#F1DDE0] transition-colors"
          >
            <Pencil className="h-3 w-3" />
            <span>{editing ? 'Done' : 'Edit'}</span>
          </button>
          {onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              aria-label="Regenerate prompt"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[#D28B96]/25 bg-[#1D1015]/55 text-[#D28B96] hover:text-[#F1DDE0] transition-colors"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
      <div className="p-3.5">
        {editing ? (
          <textarea
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            rows={4}
            className="nexora-input w-full rounded-xl p-2.5 text-xs leading-relaxed text-[#F1DDE0]"
          />
        ) : (
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[#F1DDE0]/95">
            {promptText}
          </p>
        )}
      </div>
    </div>
  );
}

function RichCodeBlock({
  code,
  language,
  onCopy,
}: {
  code: string;
  language: string;
  onCopy?: (text: string) => void;
}) {
  const lines = code.replace(/\n$/, '').split('\n');
  const isLong = lines.length > 14;
  const [expanded, setExpanded] = useState(!isLong);
  const [copied, setCopied] = useState(false);

  const visibleLines = expanded ? lines : lines.slice(0, 10);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      onCopy?.(code);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      onCopy?.(code);
    }
  };

  return (
    <div
      data-testid="nexora-code-block"
      className="my-3 overflow-hidden rounded-2xl border border-[#D28B96]/25 bg-[#1D1015]/92"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[#D28B96]/15 bg-[#421B29]/70 px-3.5 py-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#D28B96] uppercase tracking-wider">
          <Code2 className="h-3.5 w-3.5" />
          <span>{language}</span>
        </span>
        <div className="flex items-center gap-1.5">
          {isLong && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex h-6 items-center gap-1 rounded-full border border-[#D28B96]/25 px-2 text-[10px] font-medium text-[#D28B96] hover:text-[#F1DDE0]"
            >
              {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              <span>{expanded ? 'Collapse' : `Expand (${lines.length})`}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex h-6 items-center gap-1 rounded-full border border-[#D28B96]/30 bg-[#702B40]/60 px-2.5 text-[10px] font-semibold text-[#F1DDE0] hover:bg-[#A64C61]/70 transition-colors"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
      <div className="nexora-scroll overflow-x-auto p-3.5">
        <pre className="m-0 bg-transparent p-0 text-[12.5px] leading-relaxed font-mono">
          <code>
            {visibleLines.map((line, i) => (
              <div key={i} className="table-row">
                <span className="table-cell select-none pr-3 text-right text-[11px] text-[#D28B96]/40 tabular-nums">
                  {i + 1}
                </span>
                <span className="table-cell whitespace-pre">
                  {tokenizeCodeLine(line).map((tok, j) => {
                    const cls =
                      tok.kind === 'keyword'
                        ? 'text-[#D28B96] font-semibold'
                        : tok.kind === 'string'
                          ? 'text-[#F1DDE0] underline decoration-[#A64C61]/40 underline-offset-2'
                          : tok.kind === 'comment'
                            ? 'text-[#D28B96]/55 italic'
                            : tok.kind === 'number'
                              ? 'text-[#A64C61] font-semibold'
                              : 'text-[#F1DDE0]/90';
                    return (
                      <span key={j} className={cls}>
                        {tok.value}
                      </span>
                    );
                  })}
                </span>
              </div>
            ))}
          </code>
        </pre>
      </div>
      {!expanded && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="w-full border-t border-[#D28B96]/15 bg-[#421B29]/45 py-1.5 text-[11px] font-medium text-[#D28B96] hover:text-[#F1DDE0]"
        >
          Show {lines.length - 10} more lines
        </button>
      )}
    </div>
  );
}

function DiagramCard({ raw }: { raw: string }) {
  const parsed = parseDiagramBlock(raw);
  if (parsed.nodes.length === 0) return null;

  return (
    <div
      data-testid="nexora-diagram-card"
      className="my-3 overflow-hidden rounded-2xl border border-[#D28B96]/30 bg-[#1D1015]/85 shadow-[0_10px_28px_rgba(29,16,21,0.48)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[#D28B96]/20 bg-[#421B29]/75 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-[#D28B96]" />
          <p className="truncate text-xs font-semibold tracking-wide text-[#F1DDE0]">
            {parsed.title}
          </p>
        </div>
        <span className="shrink-0 text-[10px] font-medium uppercase tracking-wider text-[#D28B96]/85">
          {parsed.nodes.length} stages
        </span>
      </div>
      <div className="p-3.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-stretch sm:gap-2">
          {parsed.nodes.map((node, idx) => (
            <div key={idx} className="flex flex-col items-center sm:flex-row sm:items-center gap-2">
              <div className="w-full sm:w-auto sm:min-w-[132px] sm:max-w-[210px] rounded-xl border border-[#D28B96]/28 bg-[#421B29]/55 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[#702B40] text-[10px] font-semibold text-[#F1DDE0] tabular-nums">
                    {idx + 1}
                  </span>
                  <span className="text-xs font-semibold leading-snug text-[#F1DDE0]">
                    {node.label}
                  </span>
                </div>
                {node.detail && (
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[#D28B96]/90">
                    {node.detail}
                  </p>
                )}
              </div>
              {idx < parsed.nodes.length - 1 && (
                <>
                  <ArrowDown className="h-3.5 w-3.5 shrink-0 text-[#A64C61] sm:hidden" aria-hidden="true" />
                  <ArrowRight className="hidden h-3.5 w-3.5 shrink-0 text-[#A64C61] sm:block" aria-hidden="true" />
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ExpandableStepsCard({ raw }: { raw: string }) {
  const parsed = parseStepsBlock(raw);
  const [openIndices, setOpenIndices] = useState<Set<number>>(() => new Set([0]));

  if (parsed.steps.length === 0) return null;

  const allOpen = openIndices.size === parsed.steps.length;

  const toggleIndex = (idx: number) => {
    setOpenIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const toggleAll = () => {
    if (allOpen) {
      setOpenIndices(new Set());
    } else {
      setOpenIndices(new Set(parsed.steps.map((_, i) => i)));
    }
  };

  return (
    <div
      data-testid="nexora-steps-card"
      className="my-3 overflow-hidden rounded-2xl border border-[#D28B96]/30 bg-[#1D1015]/82 shadow-[0_10px_28px_rgba(29,16,21,0.45)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D28B96]/20 bg-[#421B29]/75 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <ListOrdered className="h-3.5 w-3.5 shrink-0 text-[#D28B96]" />
          <p className="truncate text-xs font-semibold tracking-wide text-[#F1DDE0]">
            {parsed.title}
          </p>
        </div>
        <button
          type="button"
          onClick={toggleAll}
          className="text-[11px] font-medium text-[#D28B96] hover:text-[#F1DDE0] transition-colors"
        >
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      </div>
      <div className="divide-y divide-[#D28B96]/15">
        {parsed.steps.map((step, idx) => {
          const isOpen = openIndices.has(idx);
          return (
            <div key={step.number}>
              <button
                type="button"
                onClick={() => toggleIndex(idx)}
                aria-expanded={isOpen}
                className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-[#421B29]/35 transition-colors"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[#702B40] text-[10px] font-semibold text-[#F1DDE0] tabular-nums">
                    {step.number}
                  </span>
                  <span className="text-[13px] font-medium text-[#F1DDE0]">{step.title}</span>
                </div>
                {isOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#D28B96]" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#D28B96]" />
                )}
              </button>
              {isOpen && (step.detail || step.notice) && (
                <div className="px-3.5 pb-3 pl-11 space-y-2">
                  {step.detail && (
                    <p className="text-[12.5px] leading-relaxed text-[#F1DDE0]/90">{step.detail}</p>
                  )}
                  {step.notice && (
                    <div className="flex items-start gap-1.5 rounded-lg border border-[#A64C61]/35 bg-[#421B29]/50 px-2.5 py-1.5 text-[11px] text-[#D28B96]">
                      <Eye className="mt-0.5 h-3 w-3 shrink-0" />
                      <span>
                        <strong className="font-semibold text-[#F1DDE0]">What to notice:</strong>{' '}
                        {step.notice}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ExpandableDetailsCard({ raw }: { raw: string }) {
  const parsed = parseDetailsBlock(raw);
  const [open, setOpen] = useState(false);

  return (
    <div
      data-testid="nexora-details-card"
      className="my-3 overflow-hidden rounded-2xl border border-[#D28B96]/25 bg-[#1D1015]/75"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 bg-[#421B29]/55 px-3.5 py-2.5 text-left hover:bg-[#421B29]/75 transition-colors"
      >
        <span className="truncate text-xs font-semibold text-[#F1DDE0]">{parsed.title}</span>
        {open ? (
          <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#D28B96]" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#D28B96]" />
        )}
      </button>
      {open && (
        <div className="border-t border-[#D28B96]/15 px-3.5 py-3 text-[13px] leading-relaxed text-[#F1DDE0]/90 whitespace-pre-wrap">
          {parsed.body}
        </div>
      )}
    </div>
  );
}

function SafeCaptionedImage({
  src,
  alt,
  onPreviewImage,
}: {
  src: string;
  alt?: string;
  onPreviewImage?: (src: string, alt: string) => void;
}) {
  const [broken, setBroken] = useState(false);

  if (!isSafeImageSrc(src)) {
    return null;
  }

  const info = classifyImageSource(src, alt);
  const { caption, notice } = parseImageCaptionAndNotice(info.cleanAlt);

  if (broken) {
    return (
      <div className="my-2.5 flex items-center gap-2 rounded-xl border border-[#D28B96]/20 bg-[#1D1015]/60 px-3 py-2 text-xs text-[#D28B96]">
        <ImageOff className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{caption} (visual unavailable)</span>
      </div>
    );
  }

  return (
    <figure className="my-3 inline-block max-w-md overflow-hidden rounded-2xl border border-[#D28B96]/30 bg-[#1D1015]/75 p-1.5">
      <div className="relative overflow-hidden rounded-xl bg-[#1D1015]">
        <img
          src={src}
          alt={caption}
          loading="lazy"
          onError={() => setBroken(true)}
          onClick={() => onPreviewImage?.(src, caption)}
          className="max-h-80 w-auto rounded-xl object-contain cursor-zoom-in block"
        />
        <span
          className={`absolute top-2 left-2 rounded-md border px-2 py-0.5 text-[10px] font-semibold tracking-wide backdrop-blur-sm ${
            info.source === 'uploaded'
              ? 'border-[#F1DDE0]/35 bg-[#702B40]/85 text-[#F1DDE0]'
              : info.source === 'ai_illustration'
                ? 'border-[#D28B96]/35 bg-[#421B29]/85 text-[#F1DDE0]'
                : 'border-[#D28B96]/25 bg-[#1D1015]/80 text-[#D28B96]'
          }`}
        >
          {info.label}
        </span>
      </div>
      <figcaption className="px-1.5 pt-1.5 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[11px] font-medium text-[#F1DDE0]/90">{caption}</span>
          <a
            href={src}
            download
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#D28B96]/25 px-2 py-0.5 text-[10px] font-medium text-[#F1DDE0] hover:bg-[#702B40]/60"
          >
            <Download className="h-2.5 w-2.5" />
            Save
          </a>
        </div>
        {notice && (
          <p className="text-[10.5px] leading-snug text-[#D28B96]/90">
            <strong className="font-semibold text-[#F1DDE0]/90">What to notice:</strong> {notice}
          </p>
        )}
      </figcaption>
    </figure>
  );
}

export function RichMessageRenderer({
  content,
  onCopy,
  onRegenerate,
  onPreviewImage,
}: RichMessageRendererProps) {
  return (
    <div className="nexora-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children }) {
            return <>{children}</>;
          },
          code({ className, children }) {
            const raw = String(children ?? '').replace(/\n$/, '');
            const lang = normalizeLanguageLabel(className);
            const isBlock = Boolean(className) || raw.includes('\n');
            if (!isBlock) {
              return (
                <code className="rounded-md border border-[#D28B96]/20 bg-[#1D1015]/75 px-1.5 py-0.5 text-[12.5px] text-[#F1DDE0]">
                  {raw}
                </code>
              );
            }
            if (lang === 'prompt') {
              return <PromptCard raw={raw} onCopy={onCopy} onRegenerate={onRegenerate} />;
            }
            if (lang === 'diagram' || lang === 'flowchart' || lang === 'flow') {
              return <DiagramCard raw={raw} />;
            }
            if (lang === 'steps') {
              return <ExpandableStepsCard raw={raw} />;
            }
            if (lang === 'details' || lang === 'expand') {
              return <ExpandableDetailsCard raw={raw} />;
            }
            return <RichCodeBlock code={raw} language={lang} onCopy={onCopy} />;
          },
          table({ children }) {
            return (
              <div className="my-3 overflow-x-auto rounded-2xl border border-[#D28B96]/25 bg-[#1D1015]/60">
                <table className="w-full border-collapse text-left text-xs">{children}</table>
              </div>
            );
          },
          thead({ children }) {
            return <thead className="bg-[#421B29]/80 text-[#F1DDE0]">{children}</thead>;
          },
          th({ children }) {
            return (
              <th className="border-b border-[#D28B96]/25 px-3 py-2 font-semibold whitespace-nowrap">
                {children}
              </th>
            );
          },
          td({ children }) {
            return (
              <td className="border-b border-[#D28B96]/15 px-3 py-2 text-[#F1DDE0]/90 align-top">
                {children}
              </td>
            );
          },
          ol({ children }) {
            return (
              <ol className="my-2.5 space-y-2 list-decimal pl-5 marker:font-semibold marker:text-[#D28B96]">
                {children}
              </ol>
            );
          },
          blockquote({ children }) {
            return (
              <blockquote className="my-3 rounded-r-2xl border-l-3 border-l-[#A64C61] bg-[#421B29]/45 px-3.5 py-2.5 text-[#F1DDE0]/90">
                {children}
              </blockquote>
            );
          },
          hr() {
            return <hr className="my-4 border-t border-[#D28B96]/20" />;
          },
          img({ src, alt }) {
            if (!src) return null;
            return <SafeCaptionedImage src={src} alt={alt} onPreviewImage={onPreviewImage} />;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
