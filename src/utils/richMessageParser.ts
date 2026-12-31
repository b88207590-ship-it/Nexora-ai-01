export interface ParsedPromptCard {
  title: string;
  description: string;
  prompt: string;
}

/**
 * Parses fenced ```prompt block content into structured Title / Description / Prompt fields.
 */
export function parsePromptCardContent(raw: string): ParsedPromptCard {
  const lines = (raw || '').replace(/\r\n/g, '\n').split('\n');
  let title = 'AI Prompt';
  let description = '';
  const bodyLines: string[] = [];
  let inHeader = true;

  for (const line of lines) {
    const trimmed = line.trim();
    if (inHeader) {
      const titleMatch = trimmed.match(/^(?:title|name)\s*:\s*(.+)$/i);
      if (titleMatch) {
        title = titleMatch[1].trim().slice(0, 120);
        continue;
      }
      const descMatch = trimmed.match(/^(?:description|purpose|summary)\s*:\s*(.+)$/i);
      if (descMatch) {
        description = descMatch[1].trim().slice(0, 220);
        continue;
      }
      const promptStart = trimmed.match(/^prompt\s*:\s*(.*)$/i);
      if (promptStart) {
        inHeader = false;
        if (promptStart[1].trim()) bodyLines.push(promptStart[1].trim());
        continue;
      }
      if (!trimmed && (title !== 'AI Prompt' || description)) {
        inHeader = false;
        continue;
      }
      if (trimmed) {
        inHeader = false;
        bodyLines.push(line);
      }
    } else {
      bodyLines.push(line);
    }
  }

  return {
    title,
    description,
    prompt: bodyLines.join('\n').trim() || raw.trim(),
  };
}

export interface CodeToken {
  kind: 'plain' | 'keyword' | 'string' | 'comment' | 'number';
  value: string;
}

const CODE_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'import', 'export', 'from', 'type', 'interface',
  'async', 'await', 'try', 'catch', 'finally', 'throw', 'new', 'class', 'extends', 'if', 'else',
  'for', 'while', 'switch', 'case', 'break', 'continue', 'default', 'true', 'false', 'null',
  'undefined', 'def', 'elif', 'lambda', 'with', 'as', 'in', 'not', 'and', 'or', 'select',
  'where', 'insert', 'update', 'delete', 'create', 'table', 'alter', 'drop', 'into', 'values',
  'public', 'private', 'void', 'string', 'number', 'boolean', 'Promise',
]);

/**
 * Lightweight, safe tokenizer for syntax highlighting code blocks strictly using
 * NEXORA burgundy/rose palette classes without innerHTML injection.
 */
export function tokenizeCodeLine(line: string): CodeToken[] {
  if (!line) return [];
  const tokens: CodeToken[] = [];
  const regex = /(\/\/.*$|#.*$|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|`[^`\\]*(?:\\.[^`\\]*)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'plain', value: line.slice(lastIndex, match.index) });
    }
    const text = match[0];
    if (text.startsWith('//') || (text.startsWith('#') && !/^#[0-9a-f]{3,8}$/i.test(text))) {
      tokens.push({ kind: 'comment', value: text });
    } else if (text.startsWith('"') || text.startsWith("'") || text.startsWith('`')) {
      tokens.push({ kind: 'string', value: text });
    } else if (/^\d/.test(text)) {
      tokens.push({ kind: 'number', value: text });
    } else if (CODE_KEYWORDS.has(text)) {
      tokens.push({ kind: 'keyword', value: text });
    } else {
      tokens.push({ kind: 'plain', value: text });
    }
    lastIndex = match.index + text.length;
  }
  if (lastIndex < line.length) {
    tokens.push({ kind: 'plain', value: line.slice(lastIndex) });
  }
  return tokens;
}

export function normalizeLanguageLabel(className?: string): string {
  const match = (className || '').match(/language-([a-zA-Z0-9_+-]+)/);
  if (!match) return 'text';
  return match[1].toLowerCase();
}

export interface ParsedDiagramNode {
  label: string;
  detail: string;
}

export interface ParsedDiagram {
  title: string;
  nodes: ParsedDiagramNode[];
}

/**
 * Safely parses fenced ```diagram blocks into structured nodes for XSS-free React rendering.
 * Supports either single-line arrows ("A -> B -> C") or multi-line "Label | Detail" entries.
 */
export function parseDiagramBlock(raw: string): ParsedDiagram {
  const lines = (raw || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let title = 'Visual Flow';
  const nodes: ParsedDiagramNode[] = [];

  for (const line of lines) {
    const titleMatch = line.match(/^(?:title|name|diagram)\s*:\s*(.+)$/i);
    if (titleMatch) {
      title = titleMatch[1].trim().slice(0, 100);
      continue;
    }

    // Inline arrow flow: "Client -> Server -> Database" or unicode arrow
    if (/(?:\s*->\s*|\s*→\s*|\s*=>\s*)/.test(line) && !line.includes('|')) {
      const parts = line
        .split(/\s*(?:->|→|=>)\s*/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length >= 2) {
        for (const p of parts) {
          if (nodes.length >= 12) break;
          nodes.push({ label: p.slice(0, 72), detail: '' });
        }
        continue;
      }
    }

    // Pipe-separated: "Step Label | Brief explanation"
    const cleanLine = line.replace(/^(?:[-*•]|\d+[.)])\s+/, '').trim();
    const pipeParts = cleanLine.split('|').map((p) => p.trim());
    if (pipeParts.length >= 2 && pipeParts[0]) {
      if (nodes.length < 12) {
        nodes.push({
          label: pipeParts[0].slice(0, 72),
          detail: pipeParts.slice(1).join(' · ').slice(0, 180),
        });
      }
      continue;
    }

    // Colon-separated fallback: "Step Label: Explanation"
    const colonMatch = cleanLine.match(/^([^:]{2,48}):\s+(.+)$/);
    if (colonMatch) {
      if (nodes.length < 12) {
        nodes.push({
          label: colonMatch[1].trim().slice(0, 72),
          detail: colonMatch[2].trim().slice(0, 180),
        });
      }
      continue;
    }

    if (nodes.length < 12 && cleanLine) {
      nodes.push({ label: cleanLine.slice(0, 72), detail: '' });
    }
  }

  return { title, nodes };
}

export interface ParsedExpandableStep {
  number: number;
  title: string;
  detail: string;
  notice: string;
}

export interface ParsedStepsBlock {
  title: string;
  steps: ParsedExpandableStep[];
}

/**
 * Safely parses fenced ```steps blocks into numbered expandable step cards.
 * Supports "Step 1: Title | Detail | Notice: What to check" or "1. Title | Detail".
 */
export function parseStepsBlock(raw: string): ParsedStepsBlock {
  const lines = (raw || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let title = 'Step-by-Step Guide';
  const steps: ParsedExpandableStep[] = [];

  for (const line of lines) {
    const titleMatch = line.match(/^(?:title|guide|name)\s*:\s*(.+)$/i);
    if (titleMatch) {
      title = titleMatch[1].trim().slice(0, 100);
      continue;
    }

    const stripped = line.replace(/^(?:step\s+\d+\s*[:.)\-]?\s*|\d+[.)]\s+)/i, '').trim();
    if (!stripped) continue;

    const parts = stripped.split('|').map((p) => p.trim()).filter(Boolean);
    let stepTitle = parts[0] || stripped;
    let detail = '';
    let notice = '';

    for (let i = 1; i < parts.length; i++) {
      const noticeMatch = parts[i].match(/^(?:notice|what\s+to\s+notice|tip|check)\s*:\s*(.+)$/i);
      if (noticeMatch) {
        notice = noticeMatch[1].trim().slice(0, 200);
      } else {
        detail = detail ? `${detail} ${parts[i]}` : parts[i];
      }
    }

    if (!detail && parts.length === 1) {
      const dashParts = stepTitle.split(/\s+[—–-]\s+/);
      if (dashParts.length >= 2) {
        stepTitle = dashParts[0].trim();
        detail = dashParts.slice(1).join(' — ').trim();
      }
    }

    if (steps.length < 16) {
      steps.push({
        number: steps.length + 1,
        title: stepTitle.slice(0, 96),
        detail: detail.slice(0, 420),
        notice,
      });
    }
  }

  return { title, steps };
}

export type ImageSourceKind = 'uploaded' | 'ai_illustration' | 'reference';

/**
 * Validates that an image URL is safe to render (never javascript: or text/html data URLs).
 */
export function isSafeImageSrc(src: string | undefined | null): boolean {
  if (!src || typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return true;
  }
  if (/^(?:blob:|https?:\/\/)/i.test(trimmed)) return true;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  return false;
}

/**
 * Distinguishes clearly between user-uploaded images, AI-generated illustrations, and reference images.
 */
export function classifyImageSource(
  src: string,
  alt: string | undefined | null,
): { source: ImageSourceKind; label: string; cleanAlt: string } {
  const rawAlt = (alt || '').trim();
  if (/^\[(?:user[\s-])?uploaded(?:\s+image)?\]\s*/i.test(rawAlt)) {
    return {
      source: 'uploaded',
      label: 'Uploaded',
      cleanAlt: rawAlt.replace(/^\[(?:user[\s-])?uploaded(?:\s+image)?\]\s*/i, '').trim() || 'User-uploaded image',
    };
  }
  if (/^\[ai(?:\s+(?:generated|illustration|image))?\]\s*/i.test(rawAlt)) {
    return {
      source: 'ai_illustration',
      label: 'AI Illustration',
      cleanAlt: rawAlt.replace(/^\[ai(?:\s+(?:generated|illustration|image))?\]\s*/i, '').trim() || 'AI-generated illustration',
    };
  }
  if (/^\[reference(?:\s+image)?\]\s*/i.test(rawAlt)) {
    return {
      source: 'reference',
      label: 'Reference',
      cleanAlt: rawAlt.replace(/^\[reference(?:\s+image)?\]\s*/i, '').trim() || 'Reference image',
    };
  }
  if (/^data:image\//i.test(src.trim())) {
    return {
      source: 'ai_illustration',
      label: 'AI Illustration',
      cleanAlt: rawAlt || 'AI-generated illustration',
    };
  }
  return {
    source: 'reference',
    label: 'Reference',
    cleanAlt: rawAlt || 'Reference image',
  };
}

/**
 * Maps internal conversational mood identifiers to subtle, non-diagnostic tone labels.
 */
export function formatToneLabel(mood: string | undefined | null): string | null {
  switch ((mood || '').toLowerCase()) {
    case 'happy':
      return 'Warm';
    case 'sad':
      return 'Gentle';
    case 'angry':
      return 'Calm';
    case 'stressed':
      return 'Steady';
    case 'playful':
      return 'Playful';
    case 'curious':
      return 'Curious';
    case 'excited':
      return 'Upbeat';
    case 'calm':
      return 'Serene';
    case 'serious':
      return 'Focused';
    case 'confident':
      return 'Assured';
    case 'tired':
      return 'Soft';
    default:
      return null;
  }
}

export interface ParsedDetailsBlock {
  title: string;
  body: string;
}

/**
 * Parses fenced ```details blocks for collapsible deep-dive explanations.
 */
export function parseDetailsBlock(raw: string): ParsedDetailsBlock {
  const lines = (raw || '').replace(/\r\n/g, '\n').split('\n');
  let title = 'More details';
  const bodyLines: string[] = [];
  let inHeader = true;

  for (const line of lines) {
    const trimmed = line.trim();
    if (inHeader) {
      const m = trimmed.match(/^(?:title|summary|heading)\s*:\s*(.+)$/i);
      if (m) {
        title = m[1].trim().slice(0, 120);
        inHeader = false;
        continue;
      }
      if (!trimmed) continue;
      inHeader = false;
    }
    bodyLines.push(line);
  }

  return {
    title,
    body: bodyLines.join('\n').trim() || raw.trim(),
  };
}

/**
 * Splits optional "Caption | Notice: What to notice" text from markdown image alt text.
 */
export function parseImageCaptionAndNotice(alt: string): { caption: string; notice: string } {
  const raw = (alt || '').trim();
  const match = raw.match(/^([\s\S]+?)\s*\|\s*(?:notice|what\s+to\s+notice)\s*:\s*([\s\S]+)$/i);
  if (match) {
    return {
      caption: match[1].trim().slice(0, 160),
      notice: match[2].trim().slice(0, 220),
    };
  }
  return { caption: raw, notice: '' };
}
