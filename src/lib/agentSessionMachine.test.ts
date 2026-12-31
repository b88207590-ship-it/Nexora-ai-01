import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AgentSessionMachine,
  getPlatformCapabilities,
  normalizeCommandKey,
} from './agentSessionMachine';

test('continuous multi-command lifecycle returns to listening automatically without restarting session', () => {
  let clock = 1000;
  const states: string[] = [];
  const machine = new AgentSessionMachine({
    now: () => clock,
    onStateChange: (next) => states.push(next),
  });

  const sessionId = machine.startSession();
  assert.equal(machine.getState(), 'listening');
  assert.equal(machine.isSessionActive(), true);

  // Command 1
  const c1 = machine.enqueueCommand('Open Chrome');
  assert.equal(c1.accepted, true);
  const t1 = machine.startNextTask();
  assert.ok(t1);
  assert.equal(machine.getState(), 'understanding');
  machine.markPlanning();
  machine.markExecuting();
  assert.equal(machine.acknowledgeAction(t1.actionId), true);
  machine.beginVerifying('Checking Chrome window');
  assert.equal(machine.getState(), 'verifying');
  machine.completeActiveTask('Chrome is open');
  assert.equal(machine.getState(), 'listening');

  // Command 2 in the SAME session without restarting
  clock += 500;
  const c2 = machine.enqueueCommand('Now open YouTube');
  assert.equal(c2.accepted, true);
  const t2 = machine.startNextTask();
  assert.ok(t2);
  machine.markExecuting();
  machine.beginVerifying('Checking YouTube tab');
  machine.completeActiveTask('YouTube loaded');
  assert.equal(machine.getState(), 'listening');
  assert.equal(machine.startSession(), sessionId);

  const diag = machine.getDiagnostics();
  assert.equal(diag.sessionId, sessionId);
  assert.equal(diag.completedCount, 2);
  assert.equal(diag.failedCount, 0);
  assert.equal(diag.ackCount, 1);
  assert.ok(states.includes('verifying'));
  assert.ok(states.includes('completed'));
});

test('failure recovery retries once then fails gracefully while staying in listening mode', () => {
  const machine = new AgentSessionMachine({ maxRetries: 1 });
  machine.startSession();
  machine.enqueueCommand('Click Compose');
  machine.startNextTask();
  machine.markExecuting();

  const retry = machine.attemptRecovery('Element not yet rendered');
  assert.equal(retry.shouldRetry, true);
  assert.equal(retry.attempt, 2);
  assert.equal(machine.getState(), 'recovering');

  // After exhausting retry, fail task — session remains active!
  const retry2 = machine.attemptRecovery('Element still missing');
  assert.equal(retry2.shouldRetry, false);
  machine.failActiveTask('Compose button not found');
  assert.equal(machine.getState(), 'listening');
  assert.equal(machine.isSessionActive(), true);
  assert.equal(machine.getDiagnostics().recoveredCount, 1);
  assert.equal(machine.getDiagnostics().failedCount, 1);
});

test('duplicate commands and replayed actionIds are suppressed inside window, allowed after window', () => {
  let clock = 5000;
  const machine = new AgentSessionMachine({ dedupeWindowMs: 2000, now: () => clock });
  machine.startSession();

  const first = machine.enqueueCommand('Open  YouTube', { actionId: 'act_fixed_1' });
  assert.equal(first.accepted, true);

  const dupText = machine.enqueueCommand('open youtube');
  assert.equal(dupText.accepted, false);
  assert.equal(dupText.reason, 'duplicate');

  clock += 3000;
  const dupId = machine.enqueueCommand('Open Gmail', { actionId: 'act_fixed_1' });
  assert.equal(dupId.accepted, false);
  assert.equal(dupId.reason, 'duplicate');

  const afterWindow = machine.enqueueCommand('Open YouTube');
  assert.equal(afterWindow.accepted, true);
  assert.equal(machine.getDiagnostics().droppedDuplicates, 2);
  assert.equal(normalizeCommandKey('  Open   YouTube '), 'open youtube');
});

test('FIFO queue holds multiple consecutive commands and pause/stop work cleanly', () => {
  const machine = new AgentSessionMachine();
  machine.startSession();

  assert.equal(machine.enqueueCommand('Open Chrome').accepted, true);
  assert.equal(machine.enqueueCommand('Search AI news').accepted, true);
  assert.equal(machine.getQueueLength(), 2);

  machine.pause('User paused');
  assert.equal(machine.getState(), 'paused');
  assert.equal(machine.enqueueCommand('Should wait').accepted, false);

  machine.resume();
  assert.equal(machine.getState(), 'listening');
  const canceled = machine.cancelAll('Emergency stop');
  assert.equal(canceled, 2);
  assert.equal(machine.getQueueLength(), 0);

  machine.stopSession('OFF');
  assert.equal(machine.getState(), 'idle');
  assert.equal(machine.isSessionActive(), false);
});

test('platform capability matrix reports honest iOS and Web Browser restrictions', () => {
  const rows = getPlatformCapabilities();
  const ios = rows.find((r) => r.platform.includes('iOS'));
  const win = rows.find((r) => r.platform.includes('Windows'));
  assert.ok(ios && win);
  assert.equal(ios.backgroundWake, 'unsupported');
  assert.equal(ios.realCursorControl, 'unsupported');
  assert.equal(win.realCursorControl, 'supported');
  assert.equal(win.floatingOverlay, 'supported');
});

test('SKY 2.0 voice lifecycle supports starting and repeated wake_detected transitions', () => {
  const states: string[] = [];
  const machine = new AgentSessionMachine({
    onStateChange: (next) => states.push(next),
  });
  machine.markStarting('Starting microphone');
  assert.equal(machine.getState(), 'starting');
  machine.startSession();
  assert.equal(machine.getState(), 'listening');
  machine.markWakeDetected('Hey NEXORA');
  assert.equal(machine.getState(), 'wake_detected');
  machine.enqueueCommand('Open YouTube');
  machine.startNextTask();
  machine.markExecuting('Opening YouTube');
  machine.beginVerifying('Verifying YouTube');
  machine.completeActiveTask('Completed');
  assert.equal(machine.getState(), 'listening');

  // Repeat wake detection in same session without restarting mic
  machine.markWakeDetected('Hey NEXORA');
  assert.equal(machine.getState(), 'wake_detected');
  assert.ok(states.includes('starting'));
  assert.ok(states.includes('wake_detected'));
});
