import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectLivePlatformCapabilities,
  mapMediaError,
  requestCameraStream,
} from './liveMediaController.ts';

describe('liveMediaController', () => {
  it('maps real MediaDevices errors to friendly non-technical guidance', () => {
    assert.ok(
      mapMediaError(new DOMException('denied', 'NotAllowedError'), 'microphone').includes('denied'),
    );
    assert.ok(
      mapMediaError(new DOMException('missing', 'NotFoundError'), 'camera').includes('No camera'),
    );
    assert.ok(
      mapMediaError(new DOMException('busy', 'NotReadableError'), 'camera').includes('already in use'),
    );
    assert.ok(
      mapMediaError(new DOMException('http', 'SecurityError'), 'screen').includes('HTTPS'),
    );
  });

  it('never simulates screen sharing when browser APIs are unavailable', () => {
    const caps = detectLivePlatformCapabilities();
    assert.equal(caps.hasGetDisplayMedia, false);
    assert.equal(caps.hasNativeAndroidScreenShare, false);
    assert.equal(caps.canShareScreen, false);
    assert.ok(typeof caps.screenShareLimitationNote === 'string');
  });

  it('never falls back to front camera when strictFacing is true for back camera', async () => {
    const originalNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    let calls = 0;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => {
            calls += 1;
            throw new DOMException('No back camera', 'OverconstrainedError');
          },
        },
      },
    });
    try {
      await assert.rejects(() => requestCameraStream('back', undefined, true));
      assert.equal(calls, 1);
    } finally {
      if (originalNav) {
        Object.defineProperty(globalThis, 'navigator', originalNav);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });
});
