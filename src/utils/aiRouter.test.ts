import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectAspectRatio,
  detectImageStyle,
  routeUserRequest,
} from './aiRouter.ts';

describe('aiRouter', () => {
  it('routes normal text prompts to chat', () => {
    const res = routeUserRequest({
      text: 'Explain how quantum tunneling works in simple terms',
      hasImageAttachment: false,
    });
    assert.equal(res.task, 'chat');
  });

  it('routes natural English image creation prompts to image_generate with photorealistic default', () => {
    const res = routeUserRequest({
      text: 'Create a realistic portrait of a smiling woman in golden hour sunlight',
      hasImageAttachment: false,
    });
    assert.equal(res.task, 'image_generate');
    assert.equal(res.style, 'photorealistic');
    assert.equal(res.aspectRatio, '3:4');
  });

  it('routes Telugu and Tanglish image creation requests to image_generate', () => {
    const res = routeUserRequest({
      text: 'ఒక అందమైన సింహం ఫోటో తయారు చేయి',
      hasImageAttachment: false,
    });
    assert.equal(res.task, 'image_generate');
    assert.equal(res.style, 'photorealistic');

    const forest = routeUserRequest({
      text: 'ఇప్పుడు నాకు ఒక అందమైన అడవి బొమ్మ క్రియేట్ చేసి ఇవ్వు',
      hasImageAttachment: false,
    });
    assert.equal(forest.task, 'image_generate');

    const tanglish = routeUserRequest({
      text: 'oka dog photo ivvu',
      hasImageAttachment: false,
    });
    assert.equal(tanglish.task, 'image_generate');
  });

  it('auto-detects anime, 3D, logo, and cinematic styles', () => {
    assert.equal(detectImageStyle('Generate an anime samurai in rain'), 'anime');
    assert.equal(detectImageStyle('Create a 3D cute robot character'), '3d');
    assert.equal(detectImageStyle('Design a minimal luxury logo'), 'logo');
    assert.equal(detectImageStyle('Make a cinematic night city photo'), 'cinematic');
  });

  it('auto-detects wallpaper and widescreen aspect ratios', () => {
    assert.equal(detectAspectRatio('Create a dark gold phone wallpaper'), '9:16');
    assert.equal(detectAspectRatio('Make a widescreen 16:9 mountain banner'), '16:9');
    assert.equal(detectAspectRatio('Generate a square product photo of perfume'), '1:1');
  });

  it('routes image attachment + edit instruction to image_edit', () => {
    const res = routeUserRequest({
      text: 'Change the background to a luxury studio and make it cinematic',
      hasImageAttachment: true,
    });
    assert.equal(res.task, 'image_edit');
    assert.equal(res.style, 'cinematic');
  });

  it('routes image attachment + question to vision', () => {
    const res = routeUserRequest({
      text: 'What kind of car is shown in this picture?',
      hasImageAttachment: true,
    });
    assert.equal(res.task, 'vision');
  });

  it('routes follow-up edit command after generated image to image_edit', () => {
    const res = routeUserRequest({
      text: 'Replace the background with a rainy neon street',
      hasImageAttachment: false,
      hasRecentGeneratedImage: true,
    });
    assert.equal(res.task, 'image_edit');
  });

  it('routes short natural Telugu and English photo phrases directly to image_generate', () => {
    assert.equal(
      routeUserRequest({ text: 'అందమైన అడవిలో సూర్యోదయం ఫోటో', hasImageAttachment: false }).task,
      'image_generate',
    );
    assert.equal(
      routeUserRequest({ text: 'కుక్కపిల్ల బొమ్మ', hasImageAttachment: false }).task,
      'image_generate',
    );
    assert.equal(
      routeUserRequest({ text: 'cute golden retriever puppy photo', hasImageAttachment: false })
        .task,
      'image_generate',
    );
    assert.equal(
      routeUserRequest({ text: 'forest sunrise wallpaper', hasImageAttachment: false }).task,
      'image_generate',
    );
  });

  it('keeps questions about images or logos in chat', () => {
    assert.equal(
      routeUserRequest({ text: 'what is a logo?', hasImageAttachment: false }).task,
      'chat',
    );
    assert.equal(
      routeUserRequest({ text: 'Explain how a photo sensor works', hasImageAttachment: false })
        .task,
      'chat',
    );
    assert.equal(
      routeUserRequest({ text: 'లోగో అంటే ఏమిటి?', hasImageAttachment: false }).task,
      'chat',
    );
  });

  it('routes structured flowcharts and diagrams to chat instead of raster image generation', () => {
    assert.equal(
      routeUserRequest({ text: 'Draw a flowchart of how HTTPS works', hasImageAttachment: false }).task,
      'chat',
    );
    assert.equal(
      routeUserRequest({ text: 'Create a diagram of OAuth login flow', hasImageAttachment: false }).task,
      'chat',
    );
    assert.equal(
      routeUserRequest({ text: 'Draw a sunset over the mountains', hasImageAttachment: false }).task,
      'image_generate',
    );
  });

  it('routes descriptive multi-adjective poster prompts directly to image_generate', () => {
    const res = routeUserRequest({
      text: 'Create a minimalist burgundy and cream geometric space exploration poster',
      hasImageAttachment: false,
    });
    assert.equal(res.task, 'image_generate');
    assert.equal(res.style, 'poster');
  });
});
