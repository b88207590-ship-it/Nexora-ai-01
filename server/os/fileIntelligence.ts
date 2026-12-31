import path from 'node:path';
import zlib from 'node:zlib';
import { inspectFileSecurity, type FileSecurityReport } from './securityGuardian.ts';

export interface AnalyzedFileResult {
  fileName: string;
  extension: string;
  detectedType:
    | 'pdf'
    | 'docx'
    | 'xlsx'
    | 'csv'
    | 'text'
    | 'image'
    | 'audio'
    | 'video'
    | 'unsupported';
  sizeBytes: number;
  charCount: number;
  wordCount: number;
  extractedTextPreview: string;
  summary: string;
  keyFindings: string[];
  structuredInfo: {
    emails: string[];
    urls: string[];
    dates: string[];
    amounts: string[];
    headings: string[];
  };
  csvStats?: {
    rowCount: number;
    columnCount: number;
    columns: string[];
    sampleRows: string[][];
  };
  honestNote?: string;
  security: FileSecurityReport;
}

export interface DocumentComparisonResult {
  fileA: string;
  fileB: string;
  similarityScore: number;
  addedLines: string[];
  removedLines: string[];
  unchangedLineCount: number;
  summary: string;
}

export interface FileOrganizationSuggestion {
  fileName: string;
  suggestedFolder: string;
  reason: string;
  category: 'documents' | 'spreadsheets' | 'media' | 'code_data' | 'archives' | 'review';
}

const MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 120;

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

/**
 * Pure Node.js ZIP entry extractor using zlib.inflateRawSync with strict entry
 * and decompressed-size caps to protect against zip bombs (zero shell calls).
 */
function readZipEntries(buffer: Buffer, wantedNames: (name: string) => boolean): Map<string, string> {
  const results = new Map<string, string>();
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65558); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return results;

  const cdCount = Math.min(MAX_ZIP_ENTRIES, buffer.readUInt16LE(eocdOffset + 10));
  let cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  let totalDecompressed = 0;

  for (let i = 0; i < cdCount && cdOffset + 46 <= buffer.length; i += 1) {
    if (buffer.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(cdOffset + 10);
    const compressedSize = buffer.readUInt32LE(cdOffset + 20);
    const uncompressedSize = buffer.readUInt32LE(cdOffset + 24);
    const nameLen = buffer.readUInt16LE(cdOffset + 28);
    const extraLen = buffer.readUInt16LE(cdOffset + 30);
    const commentLen = buffer.readUInt16LE(cdOffset + 32);
    const localOffset = buffer.readUInt32LE(cdOffset + 42);
    const name = buffer.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (!wantedNames(name)) continue;
    if (uncompressedSize > MAX_DECOMPRESSED_BYTES || totalDecompressed + uncompressedSize > MAX_DECOMPRESSED_BYTES) {
      continue;
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > buffer.length) continue;

    const slice = buffer.subarray(dataStart, dataStart + compressedSize);
    try {
      let decoded: Buffer;
      if (method === 0) {
        decoded = slice;
      } else if (method === 8) {
        decoded = zlib.inflateRawSync(slice, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
      } else {
        continue;
      }
      totalDecompressed += decoded.length;
      if (totalDecompressed > MAX_DECOMPRESSED_BYTES) break;
      results.set(name, decoded.toString('utf8'));
    } catch {
      // Skip malformed entry safely
    }
  }
  return results;
}

function extractDocxText(buffer: Buffer): string {
  const entries = readZipEntries(buffer, (name) => name === 'word/document.xml');
  const xml = entries.get('word/document.xml');
  if (!xml) return '';
  return decodeXmlEntities(
    xml
      .replace(/<\/w:p>/g, '\n')
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br\/>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractXlsxText(buffer: Buffer): { text: string; rowCount: number; columns: string[] } {
  const entries = readZipEntries(
    buffer,
    (name) => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet1\.xml$/i.test(name),
  );
  const sharedStringsXml = entries.get('xl/sharedStrings.xml') || '';
  const sharedStrings: string[] = [];
  for (const m of sharedStringsXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const t = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => decodeXmlEntities(x[1])).join('');
    sharedStrings.push(t);
  }

  const sheetXml = entries.get('xl/worksheets/sheet1.xml') || '';
  if (!sheetXml) return { text: '', rowCount: 0, columns: [] };

  const rows: string[][] = [];
  for (const rowMatch of sheetXml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2];
      const isShared = /\bt="s"/.test(attrs);
      const valMatch = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/);
      const inlineMatch = inner.match(/<t[^>]*>([\s\S]*?)<\/t>/);
      if (isShared && valMatch) {
        const idx = Number(valMatch[1]);
        cells.push(sharedStrings[idx] ?? '');
      } else if (inlineMatch) {
        cells.push(decodeXmlEntities(inlineMatch[1]));
      } else if (valMatch) {
        cells.push(decodeXmlEntities(valMatch[1]));
      }
    }
    if (cells.some((c) => c.trim())) rows.push(cells);
    if (rows.length >= 250) break;
  }

  const columns = rows[0] || [];
  const text = rows.map((r) => r.join(' | ')).join('\n');
  return { text, rowCount: Math.max(0, rows.length - 1), columns };
}

function unescapePdfString(s: string): string {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function extractPdfText(buffer: Buffer): string {
  const chunks: string[] = [];
  const latin = buffer.toString('latin1');
  const collectOperators = (content: string) => {
    for (const m of content.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
      const text = unescapePdfString(m[1]).trim();
      if (text) chunks.push(text);
    }
    for (const arrMatch of content.matchAll(/\[([\s\S]{1,1500}?)\]\s*TJ/g)) {
      const parts = [...arrMatch[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)]
        .map((x) => unescapePdfString(x[1]))
        .join('')
        .trim();
      if (parts) chunks.push(parts);
    }
  };

  // Attempt FlateDecode stream inflation safely
  let cursor = 0;
  let inflatedCount = 0;
  while (cursor < latin.length && inflatedCount < 60) {
    const startIdx = latin.indexOf('stream', cursor);
    if (startIdx === -1) break;
    const endIdx = latin.indexOf('endstream', startIdx + 6);
    if (endIdx === -1) break;
    let bodyStart = startIdx + 6;
    if (latin[bodyStart] === '\r' && latin[bodyStart + 1] === '\n') bodyStart += 2;
    else if (latin[bodyStart] === '\n' || latin[bodyStart] === '\r') bodyStart += 1;
    let bodyEnd = endIdx;
    if (latin[bodyEnd - 1] === '\n') bodyEnd -= 1;
    if (latin[bodyEnd - 1] === '\r') bodyEnd -= 1;
    const streamBytes = buffer.subarray(bodyStart, Math.max(bodyStart, bodyEnd));
    try {
      const inflated = zlib.inflateSync(streamBytes, { maxOutputLength: 2 * 1024 * 1024 }).toString('latin1');
      if (inflated.includes('Tj') || inflated.includes('TJ')) {
        collectOperators(inflated);
      }
      inflatedCount += 1;
    } catch {
      // Uncompressed stream fallback
      const raw = streamBytes.toString('latin1');
      if (raw.includes('Tj') || raw.includes('TJ')) collectOperators(raw);
    }
    cursor = endIdx + 9;
  }

  return chunks
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function parseCsvPreview(raw: string): NonNullable<AnalyzedFileResult['csvStats']> {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const columns = lines[0] ? splitLine(lines[0]) : [];
  const sampleRows = lines.slice(1, 6).map(splitLine);
  return {
    rowCount: Math.max(0, lines.length - 1),
    columnCount: columns.length,
    columns: columns.slice(0, 24),
    sampleRows,
  };
}

function extractStructuredInfo(text: string): AnalyzedFileResult['structuredInfo'] {
  const emails = [...new Set(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [])].slice(0, 10);
  const urls = [...new Set(text.match(/https?:\/\/[^\s"'<>]+/g) || [])].slice(0, 10);
  const dates = [
    ...new Set(text.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g) || []),
  ].slice(0, 10);
  const amounts = [
    ...new Set(text.match(/(?:₹|Rs\.?|\$|€)\s?\d[\d,]*(?:\.\d{1,2})?/gi) || []),
  ].slice(0, 10);
  const headings = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^#{1,4}\s+/.test(l) || (l.length >= 4 && l.length <= 70 && l === l.toUpperCase() && /[A-Z]/.test(l)))
    .slice(0, 8);
  return { emails, urls, dates, amounts, headings };
}

function summarizeText(text: string, fallbackName: string): { summary: string; keyFindings: string[] } {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) {
    return {
      summary: `Uploaded "${fallbackName}", but no readable text layer could be extracted directly.`,
      keyFindings: [],
    };
  }
  const sentences = clean
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20);
  const summary = sentences.slice(0, 2).join(' ').slice(0, 360) || clean.slice(0, 320);
  const keyFindings = sentences.slice(0, 5).map((s) => s.slice(0, 180));
  return { summary, keyFindings };
}

export function analyzeFileBuffer(input: {
  fileName: string;
  mimeType?: string;
  bytes: Buffer;
}): AnalyzedFileResult {
  const safeName = path.basename(String(input.fileName || 'document')).slice(0, 180);
  const ext = path.extname(safeName).toLowerCase();
  const security = inspectFileSecurity({
    fileName: safeName,
    mimeType: input.mimeType,
    bytes: input.bytes,
  });

  if (!security.safe && security.riskLevel === 'critical') {
    return {
      fileName: safeName,
      extension: ext,
      detectedType: 'unsupported',
      sizeBytes: input.bytes.length,
      charCount: 0,
      wordCount: 0,
      extractedTextPreview: '',
      summary: `File blocked by Security Guardian: ${security.reasons[0] || 'Unsafe file signature.'}`,
      keyFindings: security.reasons,
      structuredInfo: { emails: [], urls: [], dates: [], amounts: [], headings: [] },
      security,
    };
  }

  let detectedType: AnalyzedFileResult['detectedType'] = 'unsupported';
  let extractedText = '';
  let csvStats: AnalyzedFileResult['csvStats'];
  let honestNote: string | undefined;

  if (ext === '.txt' || ext === '.md' || ext === '.log' || ext === '.json') {
    detectedType = 'text';
    extractedText = input.bytes.toString('utf8');
  } else if (ext === '.csv') {
    detectedType = 'csv';
    extractedText = input.bytes.toString('utf8');
    csvStats = parseCsvPreview(extractedText);
  } else if (ext === '.docx') {
    detectedType = 'docx';
    extractedText = extractDocxText(input.bytes);
    if (!extractedText) {
      honestNote = 'DOCX archive could not be parsed for readable paragraph text (may be empty or password-protected).';
    }
  } else if (ext === '.xlsx') {
    detectedType = 'xlsx';
    const parsed = extractXlsxText(input.bytes);
    extractedText = parsed.text;
    if (parsed.columns.length > 0) {
      csvStats = {
        rowCount: parsed.rowCount,
        columnCount: parsed.columns.length,
        columns: parsed.columns.slice(0, 24),
        sampleRows: [],
      };
    }
    if (!extractedText) {
      honestNote = 'XLSX workbook did not contain readable cells on sheet 1.';
    }
  } else if (ext === '.pdf') {
    detectedType = 'pdf';
    extractedText = extractPdfText(input.bytes);
    if (!extractedText) {
      honestNote = 'This PDF appears scanned, image-based, or encrypted. Attach it in chat for vision analysis.';
    }
  } else if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
    detectedType = 'image';
    honestNote = 'Image validated. Send it in chat to analyze visual content with the Vision engine.';
  } else if (['.mp3', '.wav', '.m4a', '.ogg', '.aac'].includes(ext)) {
    detectedType = 'audio';
    honestNote = 'Audio file validated. Local transcription requires an audio transcription API or browser speech playback.';
  } else if (['.mp4', '.mov', '.webm', '.mkv'].includes(ext)) {
    detectedType = 'video';
    honestNote = 'Video file validated. Frame/editing operations are supported through NEXORA Video Studio.';
  } else {
    honestNote = `File type "${ext || 'unknown'}" is not directly supported for text extraction.`;
  }

  const cleanPreview = extractedText.slice(0, 6000);
  const words = extractedText.trim() ? extractedText.trim().split(/\s+/).length : 0;
  const { summary, keyFindings } = summarizeText(extractedText, safeName);

  return {
    fileName: safeName,
    extension: ext,
    detectedType,
    sizeBytes: input.bytes.length,
    charCount: extractedText.length,
    wordCount: words,
    extractedTextPreview: cleanPreview,
    summary,
    keyFindings,
    structuredInfo: extractStructuredInfo(extractedText),
    csvStats,
    honestNote,
    security,
  };
}

export function searchFileContent(text: string, query: string): Array<{ line: number; snippet: string }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter((t) => t.length >= 2);
  if (terms.length === 0) return [];
  const lines = text.split(/\r?\n/);
  const matches: Array<{ line: number; snippet: string }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const lower = lines[i].toLowerCase();
    if (terms.every((t) => lower.includes(t)) || lower.includes(q)) {
      matches.push({ line: i + 1, snippet: lines[i].trim().slice(0, 220) });
      if (matches.length >= 25) break;
    }
  }
  return matches;
}

export function compareDocuments(
  fileA: string,
  textA: string,
  fileB: string,
  textB: string,
): DocumentComparisonResult {
  const normalizeLines = (t: string) =>
    t
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  const linesA = normalizeLines(textA);
  const linesB = normalizeLines(textB);
  const setA = new Set(linesA);
  const setB = new Set(linesB);

  const addedLines = linesB.filter((l) => !setA.has(l)).slice(0, 40);
  const removedLines = linesA.filter((l) => !setB.has(l)).slice(0, 40);
  const unchangedLineCount = linesA.filter((l) => setB.has(l)).length;
  const unionSize = new Set([...linesA, ...linesB]).size;
  const similarityScore = unionSize === 0 ? 1 : Number((unchangedLineCount / unionSize).toFixed(3));

  return {
    fileA: path.basename(fileA),
    fileB: path.basename(fileB),
    similarityScore,
    addedLines,
    removedLines,
    unchangedLineCount,
    summary: `Similarity ${Math.round(similarityScore * 100)}%: ${unchangedLineCount} matching, ${addedLines.length} added, and ${removedLines.length} removed line(s).`,
  };
}

export function suggestFileOrganization(fileNames: string[]): FileOrganizationSuggestion[] {
  return fileNames.slice(0, 100).map((raw) => {
    const fileName = path.basename(String(raw || 'file'));
    const ext = path.extname(fileName).toLowerCase();
    const lower = fileName.toLowerCase();
    if (/invoice|receipt|tax|bill|statement/.test(lower)) {
      return { fileName, suggestedFolder: 'Documents/Finance', reason: 'Financial keyword in filename.', category: 'documents' };
    }
    if (['.pdf', '.doc', '.docx', '.txt', '.md'].includes(ext)) {
      return { fileName, suggestedFolder: 'Documents', reason: 'Document file format.', category: 'documents' };
    }
    if (['.xlsx', '.xls', '.csv'].includes(ext)) {
      return { fileName, suggestedFolder: 'Spreadsheets', reason: 'Tabular spreadsheet or dataset.', category: 'spreadsheets' };
    }
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) {
      return { fileName, suggestedFolder: 'Media/Images', reason: 'Image asset.', category: 'media' };
    }
    if (['.mp4', '.mov', '.webm', '.mp3', '.wav', '.m4a'].includes(ext)) {
      return { fileName, suggestedFolder: 'Media/AudioVideo', reason: 'Audio or video file.', category: 'media' };
    }
    if (['.ts', '.tsx', '.js', '.json', '.sql', '.py', '.html', '.css'].includes(ext)) {
      return { fileName, suggestedFolder: 'Projects/Code', reason: 'Source code or structured config.', category: 'code_data' };
    }
    if (['.zip', '.rar', '.7z', '.tar', '.gz'].includes(ext)) {
      return { fileName, suggestedFolder: 'Archives', reason: 'Compressed archive.', category: 'archives' };
    }
    return { fileName, suggestedFolder: 'Review', reason: 'Unclassified file type.', category: 'review' };
  });
}
