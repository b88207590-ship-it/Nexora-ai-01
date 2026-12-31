import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyImageSource,
  formatToneLabel,
  isSafeImageSrc,
  normalizeLanguageLabel,
  parseDiagramBlock,
  parseDetailsBlock,
  parseImageCaptionAndNotice,
  parsePromptCardContent,
  parseStepsBlock,
  tokenizeCodeLine,
} from './richMessageParser.ts';

describe('richMessageParser', () => {
  it('parses structured prompt card fields accurately', () => {
    const parsed = parsePromptCardContent(
      'Title: Cinematic Portrait\nDescription: Moody studio lighting\nPrompt: Ultra detailed editorial portrait, soft rim light.',
    );
    assert.equal(parsed.title, 'Cinematic Portrait');
    assert.equal(parsed.description, 'Moody studio lighting');
    assert.equal(parsed.prompt, 'Ultra detailed editorial portrait, soft rim light.');
  });

  it('falls back cleanly when prompt block has plain text only', () => {
    const parsed = parsePromptCardContent('Create a serene coastal sunrise landscape.');
    assert.equal(parsed.title, 'AI Prompt');
    assert.equal(parsed.prompt, 'Create a serene coastal sunrise landscape.');
  });

  it('tokenizes keywords, strings, numbers, and comments safely', () => {
    const tokens = tokenizeCodeLine('const count = 42; // answer');
    assert.ok(tokens.some((t) => t.kind === 'keyword' && t.value === 'const'));
    assert.ok(tokens.some((t) => t.kind === 'number' && t.value === '42'));
    assert.ok(tokens.some((t) => t.kind === 'comment' && t.value.includes('answer')));
  });

  it('normalizes code fence language labels', () => {
    assert.equal(normalizeLanguageLabel('language-typescript'), 'typescript');
    assert.equal(normalizeLanguageLabel(''), 'text');
  });

  it('parses arrow and pipe-based diagram blocks safely', () => {
    const arrow = parseDiagramBlock('Title: Request Flow\nBrowser -> Server -> Response');
    assert.equal(arrow.title, 'Request Flow');
    assert.equal(arrow.nodes.length, 3);
    assert.equal(arrow.nodes[1].label, 'Server');

    const piped = parseDiagramBlock('Title: Auth\nSign In | Enter credentials\nVerify | Confirm session');
    assert.equal(piped.nodes.length, 2);
    assert.equal(piped.nodes[0].detail, 'Enter credentials');
  });

  it('parses expandable steps with optional What to notice callouts', () => {
    const parsed = parseStepsBlock(
      'Title: Fix Connection\nStep 1: Open Settings | Select Network tab | Notice: Check Wi-Fi status\nStep 2: Reconnect | Toggle Wi-Fi off and on',
    );
    assert.equal(parsed.title, 'Fix Connection');
    assert.equal(parsed.steps.length, 2);
    assert.equal(parsed.steps[0].notice, 'Check Wi-Fi status');
    assert.equal(parsed.steps[1].number, 2);
  });

  it('validates safe image sources and classifies image source badges accurately', () => {
    assert.equal(isSafeImageSrc('https://example.com/chart.png'), true);
    assert.equal(isSafeImageSrc('data:image/png;base64,iVBORw0KGgo='), true);
    assert.equal(isSafeImageSrc('javascript:alert(1)'), false);
    assert.equal(isSafeImageSrc('data:text/html;base64,PHNjcmlwdD4='), false);

    assert.equal(classifyImageSource('https://example.com/a.png', '[Uploaded] Phone screen').source, 'uploaded');
    assert.equal(classifyImageSource('data:image/png;base64,abc', 'Diagram').source, 'ai_illustration');
    assert.equal(classifyImageSource('https://example.com/ref.png', 'Solar system').source, 'reference');
  });

  it('maps moods to subtle tone labels and hides neutral', () => {
    assert.equal(formatToneLabel('curious'), 'Curious');
    assert.equal(formatToneLabel('excited'), 'Upbeat');
    assert.equal(formatToneLabel('neutral'), null);
  });

  it('parses collapsible details blocks and image caption notice metadata', () => {
    const det = parseDetailsBlock('Title: Why TLS 1.3 is faster\nIt cuts round trips to 1-RTT.');
    assert.equal(det.title, 'Why TLS 1.3 is faster');
    assert.ok(det.body.includes('1-RTT'));

    const cap = parseImageCaptionAndNotice('Jet turbine cutaway | Notice: Compressor blades narrow toward the core');
    assert.equal(cap.caption, 'Jet turbine cutaway');
    assert.equal(cap.notice, 'Compressor blades narrow toward the core');
  });
});
