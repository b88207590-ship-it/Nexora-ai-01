import test from 'node:test';
import assert from 'node:assert/strict';
import { detectWakeWord, isWakeWordOnly } from './wakeWordDetector';
import {
  buildMultiTaskPlan,
  buildPlayStoreSearchUrl,
  buildWhatsAppPrepareUrl,
  cancelMultiTaskPlan,
  canRetryStep,
  computePlanProgress,
  groupStepsByParallelWave,
} from './multitaskPlanner';

test('detectWakeWord matches English, Telugu, and Hindi phrases and strips wake phrase for inline commands', () => {
  const en = detectWakeWord('Hey NEXORA, open WhatsApp and find Rahul');
  assert.equal(en.matched, true);
  assert.equal(en.commandText, 'open WhatsApp and find Rahul');

  const only = detectWakeWord('Hey NEXORA');
  assert.equal(only.matched, true);
  assert.equal(isWakeWordOnly('Hey NEXORA'), true);

  const te = detectWakeWord('హే నెక్సోరా యూట్యూబ్ ఓపెన్ చేయి');
  assert.equal(te.matched, true);
  assert.equal(te.commandText, 'యూట్యూబ్ ఓపెన్ చేయి');

  const hi = detectWakeWord('हे नेक्सोरा इंस्टाग्राम खोलो');
  assert.equal(hi.matched, true);
  assert.equal(hi.commandText, 'इंस्टाग्राम खोलो');

  const negative = detectWakeWord('Tell me about the weather tomorrow');
  assert.equal(negative.matched, false);
  assert.equal(negative.commandText, 'Tell me about the weather tomorrow');
});

test('buildMultiTaskPlan decomposes WhatsApp compound request with mandatory confirmation before send', () => {
  const plan = buildMultiTaskPlan(
    'open WhatsApp, find my friend Rahul, prepare a message saying I will be there in 10 minutes and send it',
  );
  assert.equal(plan.steps.length, 4);
  assert.equal(plan.steps[0].kind, 'open_app');
  assert.equal(plan.steps[1].kind, 'whatsapp_find_contact');
  assert.equal(plan.steps[1].contactName, 'Rahul');
  assert.equal(plan.steps[2].kind, 'whatsapp_prepare');
  assert.equal(plan.steps[2].requiresConfirmation, false);
  assert.equal(plan.steps[3].kind, 'whatsapp_send');
  assert.equal(plan.steps[3].requiresConfirmation, true);
  assert.ok(plan.steps[2].url?.startsWith('https://wa.me/'));
});

test('buildMultiTaskPlan groups independent app launches for safe concurrent execution', () => {
  const plan = buildMultiTaskPlan('Open YouTube and open Instagram and download Telegram');
  const playStep = plan.steps.find((s) => s.kind === 'play_store_search');
  assert.ok(playStep);
  assert.equal(playStep.url, buildPlayStoreSearchUrl('Telegram'));

  const openSteps = plan.steps.filter((s) => s.kind === 'open_website');
  assert.equal(openSteps.length, 2);
  assert.equal(openSteps[0].parallelGroup, openSteps[1].parallelGroup);

  const waves = groupStepsByParallelWave(plan.steps);
  assert.ok(waves.some((w) => w.length === 2));
});

test('buildMultiTaskPlan enforces confirmation on Gmail send/reply/organize and allows read/summarize without gate', () => {
  const summarize = buildMultiTaskPlan('Read my emails and summarize important ones');
  assert.ok(summarize.steps.some((s) => s.kind === 'gmail_read' && !s.requiresConfirmation));
  assert.ok(summarize.steps.some((s) => s.kind === 'gmail_summarize' && !s.requiresConfirmation));

  const send = buildMultiTaskPlan('Draft and send an email to alex@example.com saying Meeting moved to 4pm');
  assert.ok(send.steps.some((s) => s.kind === 'gmail_draft' && !s.requiresConfirmation));
  assert.ok(send.steps.some((s) => s.kind === 'gmail_send' && s.requiresConfirmation && s.emailTo === 'alex@example.com'));

  const org = buildMultiTaskPlan('Organize my Gmail inbox');
  assert.ok(org.steps.some((s) => s.kind === 'gmail_organize' && s.requiresConfirmation));
});

test('cancelMultiTaskPlan, progress, retry, and WhatsApp URL sanitization behave accurately', () => {
  const plan = buildMultiTaskPlan('Open WhatsApp, find Sam, prepare a message saying Hello and send it');
  plan.steps[0].status = 'completed';
  plan.steps[1].status = 'failed';
  plan.steps[1].attempts = 1;
  assert.equal(canRetryStep(plan.steps[1]), true);
  plan.steps[1].attempts = 2;
  assert.equal(canRetryStep(plan.steps[1]), false);

  const prog = computePlanProgress(plan);
  assert.equal(prog.completed, 1);
  assert.equal(prog.total, 4);
  assert.equal(prog.percent, 25);

  const canceled = cancelMultiTaskPlan(plan);
  assert.equal(canceled.status, 'canceled');
  assert.equal(canceled.steps[0].status, 'completed');
  assert.equal(canceled.steps[2].status, 'canceled');
  assert.equal(canceled.steps[3].status, 'canceled');

  assert.equal(buildWhatsAppPrepareUrl('Hi!', '+91 98765-43210'), 'https://wa.me/919876543210?text=Hi!');
});
