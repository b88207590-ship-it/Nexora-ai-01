import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkActionPermission,
  classifySensitiveText,
  defaultSkySettings,
  generatePairingToken,
  hashDeviceToken,
  isSafeUserPath,
  isValidNavigationUrl,
  sanitizeSkySettingsPatch,
  validateActionStep,
  verifyDeviceToken,
} from './skySecurity';
import { NexoraSkyEngine } from './skyEngine';

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-sky-test-'));
}

test('validateActionStep enforces allowlist and blocks shell/system escapes', () => {
  const okApp = validateActionStep({
    id: 's1',
    type: 'open_app',
    label: 'Open Chrome',
    app: 'Google Chrome',
    sensitive: false,
    status: 'pending',
  });
  assert.equal(okApp.ok, true);
  assert.equal(okApp.normalized.app, 'chrome');

  const badShell = validateActionStep({
    id: 's2',
    type: 'open_app',
    label: 'Run PowerShell',
    app: 'powershell.exe',
    sensitive: false,
    status: 'pending',
  });
  assert.equal(badShell.ok, false);

  const badUrl = validateActionStep({
    id: 's3',
    type: 'navigate_url',
    label: 'Bad scheme',
    url: 'javascript:alert(1)',
    sensitive: false,
    status: 'pending',
  });
  assert.equal(badUrl.ok, false);

  const badPath = validateActionStep({
    id: 's4',
    type: 'create_folder',
    label: 'System write',
    path: 'C:\\Windows\\System32\\hack',
    sensitive: false,
    status: 'pending',
  });
  assert.equal(badPath.ok, false);
});

test('path and URL validators protect user machines', () => {
  assert.equal(isValidNavigationUrl('https://www.youtube.com'), true);
  assert.equal(isValidNavigationUrl('file:///etc/passwd'), false);
  assert.equal(isSafeUserPath('Desktop/Projects'), true);
  assert.equal(isSafeUserPath('../../etc/shadow'), false);
  assert.equal(isSafeUserPath('C:\\Windows\\System32\\cmd.exe'), false);
});

test('classifySensitiveText flags emails, payments, deletions, and installs', () => {
  assert.equal(classifySensitiveText('Send an email to Ravi').sensitive, true);
  assert.equal(classifySensitiveText('Transfer money via UPI').sensitive, true);
  assert.equal(classifySensitiveText('Permanently delete old backups').sensitive, true);
  assert.equal(classifySensitiveText('Install software update').sensitive, true);
  assert.equal(classifySensitiveText('Open YouTube and search cricket').sensitive, false);
});

test('device pairing tokens are hashed and verified securely', () => {
  const token = generatePairingToken();
  const hash = hashDeviceToken(token);
  assert.notEqual(token, hash);
  assert.equal(verifyDeviceToken(token, hash), true);
  assert.equal(verifyDeviceToken(`${token}x`, hash), false);
});

test('settings OFF blocks screen capture, actions, and forces privacy defaults', () => {
  const off = sanitizeSkySettingsPatch(defaultSkySettings(), {
    enabled: false,
    retainScreenFrames: true,
    retainVoiceAudio: true,
  });
  assert.equal(off.enabled, false);
  assert.equal(off.retainScreenFrames, false);
  assert.equal(off.retainVoiceAudio, false);
  assert.equal(checkActionPermission('open_app', off).allowed, false);
  assert.equal(checkActionPermission('explain_screen', off).allowed, false);
});

test('NexoraSkyEngine never fakes execution without a companion and supports approvals + emergency stop', () => {
  const dir = createTempDir();
  try {
    const engine = new NexoraSkyEngine({ baseDir: dir });
    const owner = 'user:test-1';

    assert.throws(() => engine.startSession(owner), /Enable NEXORA SKY/);
    engine.updateSettings(owner, { enabled: true });

    const { device, pairingToken } = engine.pairDevice(owner, {
      deviceName: 'Windows Workstation',
      platform: 'windows',
    });
    assert.ok(pairingToken.startsWith('nsky_'));
    assert.ok(engine.authenticateCompanionToken(pairingToken)?.device.id === device.id);

    const session = engine.startSession(owner);
    assert.equal(session.status, 'active');
    assert.equal(session.companionConnected, false);

    // Non-sensitive task truthfully reports awaiting_companion instead of faking success.
    const t1 = engine.recordPlannedTask(owner, {
      commandText: 'Open Chrome',
      sourceModality: 'text',
      detectedLanguage: 'en',
      summary: 'Open Google Chrome',
      steps: [
        {
          id: 'step_1',
          type: 'open_app',
          label: 'Open Chrome',
          app: 'chrome',
          sensitive: false,
          status: 'pending',
        },
      ],
    });
    assert.equal(t1.status, 'awaiting_companion');

    // Sensitive task pauses for user confirmation.
    const t2 = engine.recordPlannedTask(owner, {
      commandText: 'Send email to team',
      sourceModality: 'text',
      detectedLanguage: 'en',
      summary: 'Send email',
      steps: [
        {
          id: 'step_2',
          type: 'click',
          label: 'Send email button',
          sensitive: true,
          sensitiveReason: 'Sending an email requires confirmation.',
          status: 'pending',
        },
      ],
    });
    assert.equal(t2.status, 'awaiting_approval');
    assert.equal(engine.getSnapshot(owner, true).pendingApprovals.length, 1);

    // Emergency stop immediately cancels pending approvals and resets session.
    const stopped = engine.stopSession(owner, 'emergency_stopped');
    assert.equal(stopped.status, 'emergency_stopped');
    assert.equal(engine.getSnapshot(owner, true).pendingApprovals.length, 0);

    // Revoking paired device removes it, records activity log, and is idempotent.
    const countBefore = engine.getSnapshot(owner, true).devices.length;
    const paired = engine.pairDevice(owner, { deviceName: 'Office PC', platform: 'windows' });
    assert.equal(engine.getSnapshot(owner, true).devices.length, countBefore + 1);
    assert.equal(engine.revokeDevice(owner, paired.device.id), true);
    assert.equal(engine.revokeDevice(owner, paired.device.id), false);
    assert.equal(engine.getSnapshot(owner, true).devices.length, countBefore);
    assert.equal(
      engine.getSnapshot(owner, true).logs.some((l) => l.message.includes('Removed paired device Office PC')),
      true,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NexoraSkyEngine tracks action_ack, deduplicates replayed action_result, and returns to listening', () => {
  const dir = createTempDir();
  try {
    const engine = new NexoraSkyEngine({ baseDir: dir });
    const owner = 'user:test-ack';
    engine.updateSettings(owner, { enabled: true });
    const { device } = engine.pairDevice(owner, { deviceName: 'Chrome Test', platform: 'chrome_extension' });

    const handlers = new Map<string, (raw?: unknown) => void>();
    const fakeWs = {
      readyState: 1,
      send: () => {},
      close: () => {},
      on: (event: string, fn: (raw?: unknown) => void) => {
        handlers.set(event, fn);
      },
    };
    engine.attachCompanionSocket(owner, { ...device, tokenHash: 'h', ownerKey: owner } as never, fakeWs as never);
    engine.startSession(owner);

    const task = engine.recordPlannedTask(owner, {
      commandText: 'Open YouTube',
      sourceModality: 'voice',
      detectedLanguage: 'en',
      summary: 'Open YouTube',
      steps: [
        {
          id: 'step_yt',
          type: 'navigate_url',
          label: 'Navigate to YouTube',
          url: 'https://www.youtube.com',
          sensitive: false,
          status: 'pending',
        },
      ],
    });
    assert.equal(task.status, 'running');

    const onMsg = handlers.get('message');
    assert.ok(onMsg);
    onMsg(JSON.stringify({ type: 'action_ack', taskId: task.id, stepId: 'step_yt', phase: 'verifying', message: 'Loading YouTube' }));
    assert.equal(engine.getDiagnostics(owner, true).executionPhase, 'verifying');
    assert.equal(engine.getDiagnostics(owner, true).ackCount, 1);

    const resultPayload = JSON.stringify({
      type: 'action_result',
      taskId: task.id,
      stepId: 'step_yt',
      actionId: 'act_unique_1',
      ok: true,
      message: 'Verified YouTube tab loaded',
      activeUrl: 'https://www.youtube.com/',
    });
    onMsg(resultPayload);
    // Replay identical result (simulating socket reconnect duplicate)
    onMsg(resultPayload);

    const diag = engine.getDiagnostics(owner, true);
    assert.equal(diag.executionPhase, 'listening');
    assert.equal(diag.activeTaskId, null);
    assert.equal(diag.completedTasks, 1);
    assert.equal(diag.droppedDuplicates, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
