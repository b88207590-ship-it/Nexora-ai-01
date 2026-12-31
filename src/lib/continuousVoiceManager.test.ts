import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ContinuousVoiceManager,
  type SpeechRecognitionLike,
  type TimerAdapter,
} from './continuousVoiceManager';

class FakeTimers implements TimerAdapter {
  private nextId = 1;
  private tasks = new Map<number, { fn: () => void; ms: number }>();
  public scheduledDelays: number[] = [];

  setTimeout = (fn: () => void, ms: number) => {
    const id = this.nextId++;
    this.tasks.set(id, { fn, ms });
    this.scheduledDelays.push(ms);
    return id;
  };

  clearTimeout = (handle: unknown) => {
    this.tasks.delete(handle as number);
  };

  public pendingCount(): number {
    return this.tasks.size;
  }

  public flushAll(): void {
    const entries = Array.from(this.tasks.entries());
    this.tasks.clear();
    for (const [, task] of entries) {
      task.fn();
    }
  }
}

class FakeSpeechRecognition implements SpeechRecognitionLike {
  public lang = '';
  public continuous = false;
  public interimResults = false;
  public onstart?: (() => void) | null = null;
  public onresult: SpeechRecognitionLike['onresult'] = null;
  public onerror: SpeechRecognitionLike['onerror'] = null;
  public onend: SpeechRecognitionLike['onend'] = null;
  public started = false;
  public aborted = false;

  start(): void {
    this.started = true;
    this.onstart?.();
  }

  stop(): void {
    this.onend?.();
  }

  abort(): void {
    this.aborted = true;
    this.onend?.();
  }

  emitFinal(transcript: string, index: number): void {
    const results: Array<{ isFinal: boolean; 0: { transcript: string } }> = [];
    for (let i = 0; i <= index; i++) {
      results.push({ isFinal: i === index, 0: { transcript: i === index ? transcript : '' } });
    }
    this.onresult?.({ resultIndex: index, results });
  }

  emitInterim(transcript: string, index: number): void {
    const results: Array<{ isFinal: boolean; 0: { transcript: string } }> = [];
    for (let i = 0; i <= index; i++) {
      results.push({ isFinal: false, 0: { transcript: i === index ? transcript : '' } });
    }
    this.onresult?.({ resultIndex: index, results });
  }

  emitError(error: string): void {
    this.onerror?.({ error });
  }

  disconnect(): void {
    this.onend?.();
  }
}

test('stays continuously active across 12 consecutive commands without restarting SKY ON', () => {
  const timers = new FakeTimers();
  const instances: FakeSpeechRecognition[] = [];
  const received: string[] = [];
  const interims: string[] = [];
  let clock = 1000;

  const manager = new ContinuousVoiceManager({
    createRecognition: () => {
      const inst = new FakeSpeechRecognition();
      instances.push(inst);
      return inst;
    },
    getLanguage: () => 'en-IN',
    onFinalCommand: (cmd) => received.push(cmd),
    onInterim: (txt) => interims.push(txt),
    timers,
    now: () => clock,
  });

  // Press SKY ON once
  assert.equal(manager.start(), true);
  assert.equal(instances.length, 1);
  assert.equal(instances[0].continuous, true);
  assert.equal(instances[0].interimResults, true);
  assert.equal(manager.isListening(), true);

  const commands = [
    'Open YouTube',
    'Open Instagram',
    'Open WhatsApp',
    'Open Chrome',
    'Search Google for Telugu songs',
    'Scroll down',
    'Click this',
    'Type this hello world',
    'Go back',
    'యూట్యూబ్ ఓపెన్ చేయి',
    'కిందకు స్క్రోల్ చేయి',
    'Open another application',
  ];

  // Deliver all 12 commands back-to-back while simulating real interim results & occasional disconnects
  commands.forEach((cmd, idx) => {
    clock += 1000;
    const current = instances[instances.length - 1];
    current.emitInterim(cmd.slice(0, 6), idx);
    current.emitFinal(cmd, idx);
    assert.equal(manager.isEnabled(), true);
    // Simulate Chrome/Safari closing the recognition stream after opening YouTube/Instagram
    if (idx === 0 || idx === 1 || idx === 3) {
      current.disconnect();
      assert.equal(timers.pendingCount(), 1);
      timers.flushAll();
      assert.equal(manager.isListening(), true);
    }
  });

  assert.deepEqual(received, commands);
  assert.ok(interims.some((t) => t.length > 0));
});

test('prevents duplicate simultaneous SpeechRecognition instances', () => {
  const timers = new FakeTimers();
  const instances: FakeSpeechRecognition[] = [];

  const manager = new ContinuousVoiceManager({
    createRecognition: () => {
      const inst = new FakeSpeechRecognition();
      instances.push(inst);
      return inst;
    },
    getLanguage: () => 'en-IN',
    onFinalCommand: () => {},
    timers,
  });

  manager.start();
  manager.start();
  manager.ensureAlive();
  manager.ensureAlive();
  assert.equal(instances.length, 1);
});

test('suppresses duplicate consecutive final transcripts within dedupe window but allows repeat after window', () => {
  const timers = new FakeTimers();
  let clock = 5000;
  const received: string[] = [];
  let active!: FakeSpeechRecognition;

  const manager = new ContinuousVoiceManager({
    createRecognition: () => {
      active = new FakeSpeechRecognition();
      return active;
    },
    getLanguage: () => 'en-IN',
    onFinalCommand: (cmd) => received.push(cmd),
    dedupeWindowMs: 2500,
    timers,
    now: () => clock,
  });

  manager.start();
  active.emitFinal('Open YouTube', 0);
  clock += 800;
  active.emitFinal('open youtube', 1); // duplicate within 2.5s -> ignored
  clock += 200;
  active.emitFinal('Open Instagram', 2); // distinct -> accepted immediately
  clock += 3000;
  active.emitFinal('Open Instagram', 3); // past 2.5s window -> accepted

  assert.deepEqual(received, ['Open YouTube', 'Open Instagram', 'Open Instagram']);
});

test('recovers automatically from recoverable onerror (no-speech, network, audio-capture) with capped backoff', () => {
  const timers = new FakeTimers();
  const instances: FakeSpeechRecognition[] = [];
  const errors: string[] = [];
  const received: string[] = [];

  const manager = new ContinuousVoiceManager({
    createRecognition: () => {
      const inst = new FakeSpeechRecognition();
      instances.push(inst);
      return inst;
    },
    getLanguage: () => 'en-IN',
    onFinalCommand: (cmd) => received.push(cmd),
    onRecoverableError: (err) => errors.push(err),
    restartDelayMs: 180,
    baseBackoffMs: 250,
    maxBackoffMs: 1000,
    timers,
  });

  manager.start();
  // no-speech -> quick restart
  instances[0].emitError('no-speech');
  instances[0].disconnect();
  assert.equal(timers.scheduledDelays[0], 180);
  timers.flushAll();
  assert.equal(instances.length, 2);

  // network -> exponential backoff
  instances[1].emitError('network');
  instances[1].disconnect();
  timers.flushAll();
  assert.equal(instances.length, 3);

  // audio-capture -> recovers again
  instances[2].emitError('audio-capture');
  instances[2].disconnect();
  timers.flushAll();
  assert.equal(instances.length, 4);

  // After recovery, commands still flow seamlessly
  instances[3].emitFinal('Open Chrome', 0);
  assert.deepEqual(received, ['Open Chrome']);
  assert.deepEqual(errors, ['no-speech', 'network', 'audio-capture']);
  assert.equal(manager.getRetryAttempt(), 0); // backoff resets on healthy result
});

test('halts retries immediately on fatal permission error (not-allowed)', () => {
  const timers = new FakeTimers();
  const instances: FakeSpeechRecognition[] = [];
  const fatal: string[] = [];

  const manager = new ContinuousVoiceManager({
    createRecognition: () => {
      const inst = new FakeSpeechRecognition();
      instances.push(inst);
      return inst;
    },
    getLanguage: () => 'en-IN',
    onFinalCommand: () => {},
    onFatalError: (err) => fatal.push(err),
    timers,
  });

  manager.start();
  instances[0].emitError('not-allowed');
  assert.equal(manager.isEnabled(), false);
  assert.equal(manager.isListening(), false);
  assert.equal(timers.pendingCount(), 0);
  assert.deepEqual(fatal, ['not-allowed']);
  // Calling ensureAlive after permission denial must NOT silently loop
  assert.equal(manager.ensureAlive(), false);
  assert.equal(instances.length, 1);
});

test('pauseForTts and resumeAfterTts protect against echo without turning SKY OFF', () => {
  const timers = new FakeTimers();
  const instances: FakeSpeechRecognition[] = [];
  const received: string[] = [];

  const manager = new ContinuousVoiceManager({
    createRecognition: () => {
      const inst = new FakeSpeechRecognition();
      instances.push(inst);
      return inst;
    },
    getLanguage: () => 'en-IN',
    onFinalCommand: (cmd) => received.push(cmd),
    timers,
  });

  manager.start();
  manager.pauseForTts();
  assert.equal(manager.isEnabled(), true);
  assert.equal(manager.isListening(), false);
  assert.equal(timers.pendingCount(), 0);

  // Resume after TTS completes
  manager.resumeAfterTts();
  assert.equal(manager.isListening(), true);
  assert.equal(instances.length, 2);
  instances[1].emitFinal('Open YouTube', 0);
  assert.deepEqual(received, ['Open YouTube']);
});

test('SKY OFF (stop) immediately overrides everything, cancels timers, and ignores late callbacks', () => {
  const timers = new FakeTimers();
  const instances: FakeSpeechRecognition[] = [];
  const received: string[] = [];

  const manager = new ContinuousVoiceManager({
    createRecognition: () => {
      const inst = new FakeSpeechRecognition();
      instances.push(inst);
      return inst;
    },
    getLanguage: () => 'en-IN',
    onFinalCommand: (cmd) => received.push(cmd),
    timers,
  });

  manager.start();
  const first = instances[0];
  // Queue a pending restart right before user hits SKY OFF
  first.disconnect();
  assert.equal(timers.pendingCount(), 1);

  manager.stop();
  assert.equal(manager.isEnabled(), false);
  assert.equal(manager.isListening(), false);
  assert.equal(timers.pendingCount(), 0);

  // Even if late callbacks fire after stop, nothing restarts or emits
  timers.flushAll();
  first.emitFinal('Ghost command', 0);
  first.disconnect();
  assert.equal(instances.length, 1);
  assert.deepEqual(received, []);
});

test('recovers cleanly on microphone devicechange and exposes accurate diagnostics', () => {
  const timers = new FakeTimers();
  const instances: FakeSpeechRecognition[] = [];
  const received: string[] = [];
  let clock = 10000;

  const manager = new ContinuousVoiceManager({
    createRecognition: () => {
      const inst = new FakeSpeechRecognition();
      instances.push(inst);
      return inst;
    },
    getLanguage: () => 'en-IN',
    onFinalCommand: (cmd) => received.push(cmd),
    timers,
    now: () => clock,
  });

  manager.start();
  instances[0].emitFinal('Open YouTube', 0);
  clock += 300;
  instances[0].emitFinal('open youtube', 1); // duplicate suppressed
  clock += 500;
  manager.handleDeviceChange();

  assert.equal(instances.length, 2);
  assert.equal(instances[0].aborted, true);
  assert.equal(manager.isListening(), true);

  instances[1].emitError('audio-capture');
  instances[1].disconnect();
  timers.flushAll();
  assert.equal(instances.length, 3);

  instances[2].emitFinal('Search Telugu songs', 0);
  assert.deepEqual(received, ['Open YouTube', 'Search Telugu songs']);

  const diag = manager.getDiagnostics();
  assert.equal(diag.deviceChanges, 1);
  assert.equal(diag.recoverableErrors, 1);
  assert.equal(diag.restarts, 2);
  assert.equal(diag.finalsDelivered, 2);
  assert.equal(diag.duplicatesSuppressed, 1);
  assert.equal(diag.listening, true);
});

test('handles 20 consecutive voice commands reliably with zero duplicate instances', () => {
  const timers = new FakeTimers();
  const instances: FakeSpeechRecognition[] = [];
  const received: string[] = [];
  let clock = 20000;

  const manager = new ContinuousVoiceManager({
    createRecognition: () => {
      const inst = new FakeSpeechRecognition();
      instances.push(inst);
      return inst;
    },
    getLanguage: () => 'en-IN',
    onFinalCommand: (cmd) => received.push(cmd),
    timers,
    now: () => clock,
  });

  manager.start();
  for (let i = 0; i < 20; i++) {
    clock += 1200;
    const cmd = `Command ${i + 1}`;
    const cur = instances[instances.length - 1];
    cur.emitFinal(cmd, i);
    if (i % 5 === 4) {
      cur.disconnect();
      timers.flushAll();
    }
  }

  assert.equal(received.length, 20);
  assert.equal(manager.getDiagnostics().finalsDelivered, 20);
  assert.equal(manager.isListening(), true);
});
